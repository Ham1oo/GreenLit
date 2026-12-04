package httpapi

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log"
	"math/big"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/ethereum/go-ethereum/common"
	"greenlit/backend/internal/chain"
	"greenlit/backend/internal/store"
)

type settlementCard struct {
	ClockTime      uint64 `json:"clockTime"`
	Status         uint8  `json:"status"`
	Milestone      uint8  `json:"milestone"`
	ProofDue       string `json:"proofDue"`
	WindowEnd      string `json:"windowEnd"`
	BlockTime      uint64 `json:"blockTime"`
	Withdrawable   string `json:"withdrawableWei"`
	Stake          string `json:"stakeWei"`
	Refund         string `json:"refundWei"`
	CanRefund      bool   `json:"canRefund"`
	HasDisputed    bool   `json:"hasDisputed"`
	ProofURI       string `json:"proofURI,omitempty"`
	FileHash       string `json:"fileHash,omitempty"`
	DisputedWeight string `json:"disputedWeightWei"`
}

type milestoneCard struct {
	Share          uint16 `json:"share"`
	URI            string `json:"uri,omitempty"`
	FileHash       string `json:"fileHash,omitempty"`
	DisputedWeight string `json:"disputedWeightWei"`
}

type card struct {
	Deployment       chain.Deployment `json:"deployment"`
	EarlySettlement  bool             `json:"earlySettlement"`
	FundingClosedAt  string           `json:"fundingClosedAt,omitempty"`
	CloseReason      uint8            `json:"closeReason"`
	FinalRaisedWei   string           `json:"finalRaisedWei,omitempty"`
	Origin           *uint8           `json:"origin,omitempty"`
	SilverWei        string           `json:"silverWei,omitempty"`
	GoldWei          string           `json:"goldWei,omitempty"`
	ReleasedWei      string           `json:"releasedWei,omitempty"`
	RemainingWei     string           `json:"remainingWei,omitempty"`
	Milestones       []milestoneCard  `json:"milestones,omitempty"`
	MetadataError    string           `json:"metadataError,omitempty"`
	Supporter        *supporterCard   `json:"supporter,omitempty"`
	YesCount         *int64           `json:"yesCount,omitempty"`
	Settlement       *settlementCard  `json:"settlement,omitempty"`
	ID               string           `json:"id"`
	Author           common.Address   `json:"author"`
	GoalWei          string           `json:"goalWei"`
	RaisedWei        string           `json:"raisedWei"`
	Deadline         string           `json:"deadline"`
	MetadataHash     string           `json:"metadataHash"`
	Metadata         json.RawMessage  `json:"metadata,omitempty"`
	ContributionWei  string           `json:"contributionWei,omitempty"`
	RefundedWei      string           `json:"refundedWei,omitempty"`
	RefundTx         string           `json:"refundTx,omitempty"`
	WithdrawnWei     string           `json:"withdrawnWei,omitempty"`
	FutureWei        string           `json:"futureWei,omitempty"`
	RefundPoolWei    string           `json:"refundPoolWei,omitempty"`
	TotalRefundedWei string           `json:"totalRefundedWei,omitempty"`
	History          []chain.Event    `json:"history,omitempty"`
}

type supporterCard struct {
	ReferrerNumber string         `json:"referrerNumber,omitempty"`
	Backers        string         `json:"backers"`
	Number         string         `json:"number"`
	Invitations    string         `json:"invitations"`
	Referrer       common.Address `json:"referrer"`
	TokenID        string         `json:"tokenId"`
	Tier           uint8          `json:"tier"`
}

func campaignCard(ctx context.Context, db *store.Store, s *chain.Snapshot, id *big.Int, backer string, details bool) (card, error) {
	c, err := s.Campaign(ctx, id)
	if err != nil {
		return card{}, err
	}
	result := card{Deployment: s.Deployment, EarlySettlement: s.EarlySettlement, ID: id.String(), Author: c.Author, GoalWei: c.Goal.String(), RaisedWei: c.Raised.String(),
		Deadline: strconv.FormatUint(c.Deadline, 10), MetadataHash: common.Hash(c.MetadataHash).Hex()}
	closure, err := s.FundingClosure(ctx, id)
	if err != nil {
		return card{}, err
	}
	if closure != nil {
		result.FundingClosedAt = closure.FundingClosedAt.String()
		result.CloseReason = closure.Reason
		result.FinalRaisedWei = closure.FinalRaised.String()
	}
	body, err := db.Read(ctx, "metadata", result.MetadataHash)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return card{}, err
	}
	if body != nil {
		var m metadata
		if hash(body) != result.MetadataHash || json.Unmarshal(body, &m) != nil {
			result.MetadataError = "Хеш описания не совпадает с записью в контракте."
		} else if common.HexToAddress(m.Author) == c.Author {
			result.Metadata = body
			count, err := db.SignalCount(ctx, signalKey(s.Deployment, result.MetadataHash))
			if err != nil {
				return card{}, err
			}
			result.YesCount = &count
		}
	}
	terms, err := s.Terms(ctx, id)
	if err != nil {
		return card{}, err
	}
	if terms != nil {
		result.Origin = &terms.Origin
		result.SilverWei, result.GoldWei = terms.SilverThreshold.String(), terms.GoldThreshold.String()
	}
	p, err := s.Supporter(ctx, id, common.HexToAddress(backer))
	if err != nil {
		return card{}, err
	}
	if p != nil {
		result.Supporter = &supporterCard{Backers: p.Backers.String(), Number: p.Number.String(), Invitations: p.Invitations.String(), Referrer: p.Referrer, TokenID: p.TokenId.String(), Tier: p.Tier}
		if details && p.Referrer != (common.Address{}) {
			inviter, err := s.Supporter(ctx, id, p.Referrer)
			if err != nil {
				return card{}, err
			}
			result.Supporter.ReferrerNumber = inviter.Number.String()
		}
	}
	if backer != "" {
		total, err := s.Contribution(ctx, id, common.HexToAddress(backer))
		if err != nil {
			return card{}, err
		}
		result.ContributionWei = total.String()
	}
	state, err := s.Settlement(ctx, id, common.HexToAddress(backer))
	if err != nil {
		return card{}, err
	}
	if state != nil {
		ledger, err := s.Ledger(ctx, id)
		if err != nil {
			return card{}, err
		}
		result.ReleasedWei = ledger.Released.String()
		result.WithdrawnWei = new(big.Int).Sub(ledger.Released, ledger.Withdrawable).String()
		result.TotalRefundedWei = ledger.Refunded.String()
		result.RefundPoolWei = "0"
		result.FutureWei = "0"
		if state.Status == 2 {
			result.RefundPoolWei = c.Raised.String()
		}
		if state.Status == 3 {
			result.RefundPoolWei = ledger.RefundPool.String()
		}
		if state.Status == 0 || state.Status == 1 {
			result.FutureWei = new(big.Int).Sub(c.Raised, ledger.Released).String()
		}
		remaining := new(big.Int).Sub(c.Raised, ledger.Released)
		if state.Status == 3 {
			remaining.Set(ledger.RefundPool)
		}
		result.RemainingWei = remaining.Sub(remaining, ledger.Refunded).String()
		if details {
			stages, err := s.Milestones(ctx, id)
			if err != nil {
				return card{}, err
			}
			for _, m := range stages {
				item := milestoneCard{Share: m.Share, URI: m.Uri, DisputedWeight: m.DisputedWeight.String()}
				if m.Uri != "" {
					item.FileHash = common.Hash(m.FileHash).Hex()
				}
				result.Milestones = append(result.Milestones, item)
			}
			result.History, err = s.History(ctx, id)
			if err != nil {
				return card{}, err
			}
			for _, event := range result.History {
				if closure == nil && event.Name == "Finalized" {
					result.FundingClosedAt = strconv.FormatUint(event.Time, 10)
					result.CloseReason = 1
					result.FinalRaisedWei = c.Raised.String()
				}
				if event.Name == "Refunded" && strings.EqualFold(event.Account, backer) {
					result.RefundedWei, result.RefundTx = event.AmountWei, event.Transaction
				}
			}
		}
		info := &settlementCard{
			ClockTime: max(s.BlockTime, uint64(time.Now().Unix())),
			Status:    state.Status, Milestone: state.Milestone, ProofDue: state.ProofDue.String(),
			WindowEnd: state.WindowEnd.String(), BlockTime: s.BlockTime, Withdrawable: state.Withdrawable.String(),
			Stake: state.Stake.String(), Refund: state.RefundWei.String(), CanRefund: state.CanRefund,
			HasDisputed: state.HasDisputed, DisputedWeight: "0",
		}
		if state.WindowEnd.Sign() > 0 {
			m, err := s.Milestone(ctx, id, state.Milestone)
			if err != nil {
				return card{}, err
			}
			info.ProofURI = m.Uri
			info.FileHash = common.Hash(m.FileHash).Hex()
			info.DisputedWeight = m.DisputedWeight.String()
		}
		result.Settlement = info
	}
	return result, nil
}

type dashboard struct {
	Deployment  chain.Deployment `json:"deployment"`
	Projects    []card           `json:"projects"`
	Supported   []card           `json:"supported"`
	Invitations []card           `json:"invitations"`
}

func accountDashboard(ctx context.Context, db *store.Store, s *chain.Snapshot, viewer string) (dashboard, error) {
	result := dashboard{Deployment: s.Deployment, Projects: []card{}, Supported: []card{}, Invitations: []card{}}
	account := common.HexToAddress(viewer)
	items, err := s.AccountCampaigns(ctx, account)
	if err != nil {
		return dashboard{}, err
	}
	for _, item := range items {
		c, err := campaignCard(ctx, db, s, item.ID, viewer, false)
		if err != nil {
			return dashboard{}, err
		}
		if c.Author == account {
			result.Projects = append(result.Projects, c)
		}
		// getBackerInfo returns lifetime contributions, including after a refund.
		if c.ContributionWei != "0" {
			c.RefundedWei = item.RefundedWei
			c.RefundTx = item.RefundTx
			result.Supported = append(result.Supported, c)
		}
		if c.Supporter != nil && c.Supporter.Invitations != "0" {
			result.Invitations = append(result.Invitations, c)
		}
	}
	return result, nil
}

func addCampaignRoutes(mux *http.ServeMux, db *store.Store, source chain.Source, origin string) {
	handle := func(pattern string, fn func(context.Context, *http.Request, *chain.Snapshot) (any, error)) {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
			defer cancel()
			w.Header().Set("Cache-Control", "no-store")
			viewer := r.URL.Query().Get("backer")
			var session store.Session
			private := strings.HasPrefix(pattern, "GET /api/me/")
			if private {
				var err error
				session, err = db.Session(ctx, cookieHash(r), origin)
				if err != nil {
					authError(w, err)
					return
				}
				viewer = session.Address
				if expected := r.Header.Get("X-GreenLit-Account"); expected != "" && !strings.EqualFold(expected, viewer) {
					fail(w, 401, "Аккаунт изменился. Повторите вход.")
					return
				}
			} else if viewer != "" && !addressPattern.MatchString(viewer) {
				fail(w, 400, "expected backer address with 0x prefix")
				return
			}
			r.SetPathValue("viewer", viewer)
			selected := r.URL.Query().Get("deployment")
			if selected == "" && pattern == "GET /api/creation-deployment" {
				selected = source.CreationKey
			}
			s, err := source.Select(ctx, selected)
			if err == nil {
				defer s.Close()
				if private && strings.Contains(pattern, "/campaigns/") && session.ChainID != s.Deployment.ChainID {
					fail(w, 401, "Сеть проекта изменилась. Повторите вход.")
					return
				}
				var response any
				response, err = fn(ctx, r, s)
				if err == nil {
					reply(w, 200, response)
					return
				}
			}
			if errors.Is(err, chain.ErrNotFound) {
				fail(w, 404, "campaign not found")
				return
			}
			var input *requestError
			if errors.As(err, &input) {
				fail(w, input.status, input.message)
				return
			}
			log.Print(err)
			fail(w, 503, "Данные сети недоступны. Проверьте локальную ноду и файл деплоя.")
		})
	}
	handle("GET /api/signals/{hash}", func(ctx context.Context, r *http.Request, s *chain.Snapshot) (any, error) {
		return draftSignals(ctx, db, s.Deployment, r.PathValue("hash"), nil)
	})
	handle("POST /api/signals", func(ctx context.Context, r *http.Request, s *chain.Snapshot) (any, error) {
		body, err := readSignal(r)
		if err != nil {
			return nil, err
		}
		return draftSignals(ctx, db, s.Deployment, body.DraftHash, body)
	})
	handle("GET /api/creation-deployment", func(_ context.Context, _ *http.Request, s *chain.Snapshot) (any, error) { return s.Deployment, nil })
	handle("GET /api/deployment", func(_ context.Context, _ *http.Request, s *chain.Snapshot) (any, error) { return s.Deployment, nil })
	detail := func(ctx context.Context, r *http.Request, s *chain.Snapshot) (any, error) {
		id, ok := new(big.Int).SetString(r.PathValue("id"), 10)
		if !ok || id.Sign() <= 0 || id.BitLen() > 256 || id.String() != r.PathValue("id") {
			return nil, chain.ErrNotFound
		}
		return campaignCard(ctx, db, s, id, r.PathValue("viewer"), true)
	}
	list := func(ctx context.Context, r *http.Request, s *chain.Snapshot) (any, error) {
		ids, err := s.IDs(ctx)
		if err != nil {
			return nil, err
		}
		cards := make([]card, 0, len(ids))
		for i := len(ids) - 1; i >= 0; i-- {
			c, err := campaignCard(ctx, db, s, ids[i], r.PathValue("viewer"), false)
			if err != nil {
				return nil, err
			}
			cards = append(cards, c)
		}
		return cards, nil
	}
	handle("GET /api/campaigns", func(ctx context.Context, r *http.Request, s *chain.Snapshot) (any, error) {
		rows, err := list(ctx, r, s)
		if err != nil {
			return nil, err
		}
		if r.URL.Query().Get("deployment") != "" {
			return rows, nil
		}
		cards := rows.([]card)
		sources, err := source.Sources()
		if err != nil {
			return nil, err
		}
		for _, item := range sources[1:] {
			other, err := item.Open(ctx)
			if err != nil {
				return nil, err
			}
			rows, err := list(ctx, r, other)
			other.Close()
			if err != nil {
				return nil, err
			}
			cards = append(cards, rows.([]card)...)
		}
		return cards, nil
	})
	handle("GET /api/campaigns/{id}", detail)
	handle("GET /api/me/campaigns/{id}", detail)
	handle("GET /api/me/dashboard", func(ctx context.Context, r *http.Request, s *chain.Snapshot) (any, error) {
		result, err := accountDashboard(ctx, db, s, r.PathValue("viewer"))
		if err != nil {
			return nil, err
		}
		sources, err := source.Sources()
		if err != nil {
			return nil, err
		}
		for _, item := range sources {
			other, err := item.Open(ctx)
			if err != nil {
				return nil, err
			}
			if other.Deployment.Key() == s.Deployment.Key() {
				other.Close()
				continue
			}
			rows, err := accountDashboard(ctx, db, other, r.PathValue("viewer"))
			other.Close()
			if err != nil {
				return nil, err
			}
			result.Projects = append(result.Projects, rows.Projects...)
			result.Supported = append(result.Supported, rows.Supported...)
			result.Invitations = append(result.Invitations, rows.Invitations...)
		}
		return result, nil
	})
	handle("GET /api/me/support", func(ctx context.Context, r *http.Request, s *chain.Snapshot) (any, error) {
		result, err := accountDashboard(ctx, db, s, r.PathValue("viewer"))
		return result.Supported, err
	})
}
