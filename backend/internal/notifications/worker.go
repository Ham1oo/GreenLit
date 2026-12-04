// Package notifications indexes confirmed chain events independently of HTTP requests and login.
package notifications

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log"
	"math/big"
	"net/url"
	"strings"
	"time"

	"github.com/ethereum/go-ethereum/common"
	"greenlit/backend/internal/chain"
	"greenlit/backend/internal/store"
)

func Run(ctx context.Context, db *store.Store, source chain.Source) {
	tick := time.NewTicker(5 * time.Second)
	defer tick.Stop()
	for {
		sources, err := source.Sources()
		if err != nil {
			log.Printf("notification registry: %v", err)
		} else {
			for _, src := range sources {
				task, cancel := context.WithTimeout(ctx, 40*time.Second)
				err := Sync(task, db, src)
				cancel()
				if err != nil {
					log.Printf("notification indexer %s: %v", src.Path, err)
				}
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

// A cursor hash mismatch revokes the deployment projection and replays its bounded log batches.
// A failed RPC call never advances the cursor or announces a payment.
func Sync(ctx context.Context, db *store.Store, src chain.Source) error {
	s, err := src.Open(ctx)
	if err != nil {
		return err
	}
	defer s.Close()
	confirmations := uint64(2)
	if s.Deployment.ChainID == 31337 {
		confirmations = 1
	}
	if err = s.Confirm(ctx, confirmations); err != nil {
		return err
	}
	dep := s.Deployment.Key()
	cursor, hash, err := db.Cursor(ctx, dep)
	if err != nil {
		return err
	}
	if hash != "" {
		changed := cursor > s.Head()
		if !changed {
			actual, err := s.BlockHash(ctx, cursor)
			if err != nil {
				return err
			}
			changed = actual != hash
		}
		if changed {
			if err = db.ResetIndex(ctx, dep); err != nil {
				return err
			}
			cursor = 0
			hash = ""
		}
	}
	first := s.Deployment.BlockNumber
	if hash != "" {
		first = cursor + 1
	}
	for first <= s.Head() {
		last := min(first+999, s.Head())
		beforeHash, err := s.BlockHash(ctx, last)
		if err != nil {
			return err
		}
		events, err := s.Events(ctx, first, last, nil)
		if err != nil {
			return err
		}
		blockHash, err := s.BlockHash(ctx, last)
		if err != nil {
			return err
		}
		if blockHash != beforeHash {
			return fmt.Errorf("chain reorganized during scan")
		}
		if err = db.IndexBatch(ctx, dep, last, blockHash, events); err != nil {
			return err
		}
		first = last + 1
	}
	events, err := db.IndexedEvents(ctx, dep)
	if err != nil {
		return err
	}
	items, err := project(ctx, db, s, events)
	if err != nil {
		return err
	}
	if err = db.ProjectNotifications(ctx, dep, items); err != nil {
		return err
	}
	return db.SetNotificationClock(ctx, dep, s.BlockTime)
}

func integer(s string) *big.Int {
	n, _ := new(big.Int).SetString(s, 10)
	if n == nil {
		return new(big.Int)
	}
	return n
}
func seconds(s string) uint64 { return integer(s).Uint64() }
func key(parts ...string) string {
	h := sha256.Sum256([]byte(strings.Join(parts, "/")))
	return hex.EncodeToString(h[:])
}

type projectState struct {
	campaign      chain.Campaign
	title         string
	backers       map[string]bool
	raised        *big.Int
	released      *big.Int
	milestones    []string
	closedAt      uint64
	early         bool
	disputeWeight map[uint8]*big.Int
}

func project(ctx context.Context, db *store.Store, s *chain.Snapshot, events []chain.Event) ([]store.Notification, error) {
	dep := s.Deployment.Key()
	states := map[string]*projectState{}
	items := []store.Notification{}
	add := func(p *projectState, id, recipient, kind, identity, title, body, action string, at, deadline uint64, transaction string, timer bool) {
		n := store.Notification{ID: key(dep, identity, strings.ToLower(recipient), kind), Recipient: recipient, Deployment: dep, ChainID: s.Deployment.ChainID, Campaign: id, Kind: kind, Time: at, Title: title, Project: p.title, Body: body, Action: action, Deadline: deadline, Transaction: transaction, Timer: timer,
			URL: "?campaign=" + id + "&deployment=" + url.QueryEscape(dep) + "#settlement"}
		if kind == "proof" || strings.HasPrefix(kind, "window") {
			n.URL = strings.TrimSuffix(n.URL, "#settlement") + "#milestones"
		}
		items = append(items, n)
	}
	for _, e := range events {
		p := states[e.ID]
		if p == nil {
			c, err := s.Campaign(ctx, integer(e.ID))
			if err != nil {
				return nil, err
			}
			title := "Кампания № " + e.ID
			var milestoneNames []string
			if raw, err := db.Read(ctx, "metadata", common.Hash(c.MetadataHash).Hex()); err == nil {
				var m struct {
					Title      string
					Milestones []string
				}
				if json.Unmarshal(raw, &m) == nil && m.Title != "" {
					title = m.Title
					milestoneNames = m.Milestones
				}
			}
			p = &projectState{campaign: c, title: title, backers: map[string]bool{}, raised: new(big.Int), released: new(big.Int), milestones: milestoneNames, disputeWeight: map[uint8]*big.Int{}}
			states[e.ID] = p
		}
		identity := fmt.Sprintf("%s/%d", e.Transaction, e.Index)
		everyone := func(kind, title, body, action string, deadline uint64) {
			add(p, e.ID, p.campaign.Author.Hex(), kind, identity, title, body, action, e.Time, deadline, e.Transaction, false)
			for address := range p.backers {
				add(p, e.ID, address, kind, identity, title, body, action, e.Time, deadline, e.Transaction, false)
			}
		}
		switch e.Name {
		case "Contributed":
			p.backers[e.Account] = true
			before := new(big.Int).Set(p.raised)
			p.raised.Add(p.raised, integer(e.AmountWei))
			if before.Cmp(p.campaign.Goal) < 0 && p.raised.Cmp(p.campaign.Goal) >= 0 {
				body := "Цель достигнута. Сбор продолжается до планового срока."
				if s.EarlySettlement {
					body += " Автор вправе завершить его досрочно отдельной транзакцией."
				}
				everyone("goal", "Цель достигнута", body, "Открыть сбор", 0)
			}
		case "FundingClosed":
			p.closedAt = seconds(e.ClosedAt)
			p.early = e.Reason != nil && *e.Reason == 2
		case "Finalized":
			if e.Status != nil && *e.Status == 2 {
				everyone("shortfall", "Сбор завершён недобором", "Вкладчикам доступен полный возврат взноса; автору — возврат залога. Выплаты требуют отдельных транзакций.", "Получить возврат / залог", 0)
			} else {
				base := p.campaign.Deadline
				method := "по сроку"
				if p.early {
					base = p.closedAt
					method = "досрочно автором"
				}
				everyone("closed", "Сбор завершён "+method, fmt.Sprintf("Фактически завершён %s. Итоговый сбор %s wei. Первый материал строго до указанного срока; новые взносы закрыты.", time.Unix(int64(e.Time), 0).UTC().Format(time.RFC3339), p.raised), "Ожидать / представить материал", base+86400)
			}
		case "ProofSubmitted":
			name := fmt.Sprintf("этапа %d", *e.Milestone+1)
			if int(*e.Milestone) < len(p.milestones) {
				name += ": " + p.milestones[*e.Milestone]
			}
			for address := range p.backers {
				add(p, e.ID, address, "proof", identity, "Представлен результат "+name, "Материал: "+e.URI+". Keccak-256: "+e.FileHash+". Полное демонстрационное окно возражений — 2 минуты; хеш не подтверждает качество.", "Проверить результат", e.Time, seconds(e.WindowEnd), e.Transaction, false)
			}
		case "Disputed":
			weight := p.disputeWeight[*e.Milestone]
			if weight == nil {
				weight = new(big.Int)
				p.disputeWeight[*e.Milestone] = weight
			}
			weight.Add(weight, integer(e.AmountWei))
			add(p, e.ID, e.Account, "disputed", identity, "Ваше возражение подтверждено", fmt.Sprintf("Причина: %s; учтено %s wei, общий вес %s wei. Статус и доступные действия показаны в кампании.", [3]string{"Материал не сдан", "Несоответствие метки", "Другое"}[*e.Reason], e.AmountWei, weight), "Проверить текущий статус", e.Time, 0, e.Transaction, false)
		case "Cancelled":
			reason := "просрочен материал"
			if p.disputeWeight[*e.Milestone] != nil {
				reason = "возражения превысили 30%"
			}
			everyone("cancelled", "Кампания отменена: "+reason, "Фонд возврата "+e.AmountWei+" wei, включая залог. Сохранено начислений автору "+p.released.String()+" wei, даже если не выведены. Вкладчик запрашивает пропорциональный возврат один раз; проверьте персональное право в проекте.", "Проверить возврат / начисления", 0)
		case "MilestoneReleased":
			p.released.Add(p.released, integer(e.AmountWei))
			body := "Начислен транш " + e.AmountWei + " wei. Автор отдельно выводит средства."
			deadline := e.Time + 86400
			title := "Этап принят"
			if e.Status != nil && *e.Status == 4 {
				title = "Все этапы завершены"
				body += " Автор может вернуть оставшийся залог."
				deadline = 0
			} else {
				body += " Следующий материал строго до указанного срока."
			}
			everyone("released", title, body, "Открыть этапы / вывод", deadline)
		case "ReleasedWithdrawn":
			everyone("withdrawn", "Автор вывел начисленное", "Подтверждён вывод "+e.AmountWei+" wei на адрес создателя. Транзакция: "+e.Transaction, "Открыть финансовую историю", 0)
		case "Refunded", "StakeWithdrawn":
			title := "Возврат подтверждён"
			if e.Name == "StakeWithdrawn" {
				title = "Возврат залога подтверждён"
			}
			add(p, e.ID, e.Account, e.Name, identity, title, "Получено "+e.AmountWei+" wei. Транзакция: "+e.Transaction, "Открыть историю", e.Time, 0, e.Transaction, false)
		}
	}
	if err := schedule(ctx, db, s, states, add); err != nil {
		return nil, err
	}
	return items, nil
}

type notificationEmitter func(p *projectState, id, recipient, kind, identity, title, body, action string, at, deadline uint64, transaction string, timer bool)

// The scheduler runs even without new logs. Its stable keys contain the actual deadline;
// reconciliation retires obsolete jobs after proof, dispute, acceptance or cancellation.
func schedule(ctx context.Context, db *store.Store, s *chain.Snapshot, states map[string]*projectState, add notificationEmitter) error {
	// Time notifications are a separate, idempotent projection of current confirmed state.
	now := uint64(time.Now().Unix())
	if s.BlockTime > now {
		now = s.BlockTime
	}
	for id, p := range states {
		state, err := s.Settlement(ctx, integer(id), common.Address{})
		if err != nil {
			return err
		}
		if state == nil || state.Status != 1 {
			continue
		}
		timer := func(recipient, kind, title, body, action string, deadline uint64) error {
			enabled, err := db.Reminders(ctx, recipient)
			if err != nil {
				return err
			}
			if !enabled {
				return nil
			}
			identity := fmt.Sprintf("time/%s/%d/%s/%d", id, state.Milestone, kind, deadline)
			at := deadline
			if strings.HasSuffix(kind, "soon") {
				if strings.HasPrefix(kind, "window") {
					at -= 60
				} else {
					at -= 1800
				}
			}
			add(p, id, recipient, kind, identity, title, body, action, at, deadline, "", true)
			return nil
		}
		if state.WindowEnd.Sign() > 0 {
			end := state.WindowEnd.Uint64()
			if now+60 < end {
				continue
			}
			kind, title, body, action := "window-soon", "Скоро закончится окно возражений", "Проверьте материал. Отсутствие возражения не означает одобрение.", "Проверить результат"
			if now >= end {
				kind = "window-expired"
				title = "Окно закончилось, этап можно принять"
				body = "Срок истёк. Начисления ещё не произошло; любой адрес может принять этап транзакцией."
				action = "Принять этап"
				if err = timer(p.campaign.Author.Hex(), kind, title, body, action, end); err != nil {
					return err
				}
			}
			for address := range p.backers {
				if now < end {
					personal, err := s.Settlement(ctx, integer(id), common.HexToAddress(address))
					if err != nil {
						return err
					}
					if personal.HasDisputed {
						continue
					}
				}
				if err = timer(address, kind, title, body, action, end); err != nil {
					return err
				}
			}
		} else {
			due := state.ProofDue.Uint64()
			if now+1800 < due {
				continue
			}
			kind, title, body, action := "proof-soon", "Скоро истечёт срок материала", "Представьте ссылку и хеш файла строго до указанного срока.", "Представить материал"
			if now >= due {
				kind = "proof-expired"
				title = "Материал просрочен"
				body = "Срок истёк. Кампания ещё не отменена; любой адрес может отменить её транзакцией."
				action = "Отменить по просрочке"
				for address := range p.backers {
					if err = timer(address, kind, title, body, action, due); err != nil {
						return err
					}
				}
			}
			if err = timer(p.campaign.Author.Hex(), kind, title, body, action, due); err != nil {
				return err
			}
		}
	}

	return nil
}
