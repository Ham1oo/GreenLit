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
	"time"

	"github.com/ethereum/go-ethereum/common"
	"greenlit/backend/internal/chain"
	"greenlit/backend/internal/store"
)

type settlementCard struct {
	ClockTime    uint64 `json:"clockTime"`
	Status       uint8  `json:"status"`
	Milestone    uint8  `json:"milestone"`
	ProofDue     string `json:"proofDue"`
	WindowEnd    string `json:"windowEnd"`
	BlockTime    uint64 `json:"blockTime"`
	Withdrawable string `json:"withdrawableWei"`
	Stake        string `json:"stakeWei"`
	Refund       string `json:"refundWei"`
	CanRefund    bool   `json:"canRefund"`
	HasDisputed  bool   `json:"hasDisputed"`
	ProofURI     string `json:"proofURI,omitempty"`
	FileHash     string `json:"fileHash,omitempty"`
}

type milestoneCard struct {
	Share    uint16 `json:"share"`
	URI      string `json:"uri,omitempty"`
	FileHash string `json:"fileHash,omitempty"`
}

type card struct {
	Origin          *uint8          `json:"origin,omitempty"`
	SilverWei       string          `json:"silverWei,omitempty"`
	GoldWei         string          `json:"goldWei,omitempty"`
	ReleasedWei     string          `json:"releasedWei,omitempty"`
	RemainingWei    string          `json:"remainingWei,omitempty"`
	Milestones      []milestoneCard `json:"milestones,omitempty"`
	MetadataError   string          `json:"metadataError,omitempty"`
	Supporter       *supporterCard  `json:"supporter,omitempty"`
	YesCount        *int64          `json:"yesCount,omitempty"`
	Settlement      *settlementCard `json:"settlement,omitempty"`
	ID              string          `json:"id"`
	Author          common.Address  `json:"author"`
	GoalWei         string          `json:"goalWei"`
	RaisedWei       string          `json:"raisedWei"`
	Deadline        string          `json:"deadline"`
	MetadataHash    string          `json:"metadataHash"`
	Metadata        json.RawMessage `json:"metadata,omitempty"`
	ContributionWei string          `json:"contributionWei,omitempty"`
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
	result := card{ID: id.String(), Author: c.Author, GoalWei: c.Goal.String(), RaisedWei: c.Raised.String(),
		Deadline: strconv.FormatUint(c.Deadline, 10), MetadataHash: common.Hash(c.MetadataHash).Hex()}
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
				item := milestoneCard{Share: m.Share, URI: m.Uri}
				if m.Uri != "" {
					item.FileHash = common.Hash(m.FileHash).Hex()
				}
				result.Milestones = append(result.Milestones, item)
			}
		}
		info := &settlementCard{
			ClockTime: max(s.BlockTime, uint64(time.Now().Unix())),
			Status:    state.Status, Milestone: state.Milestone, ProofDue: state.ProofDue.String(),
			WindowEnd: state.WindowEnd.String(), BlockTime: s.BlockTime, Withdrawable: state.Withdrawable.String(),
			Stake: state.Stake.String(), Refund: state.RefundWei.String(), CanRefund: state.CanRefund,
			HasDisputed: state.HasDisputed,
		}
		if state.WindowEnd.Sign() > 0 {
			m, err := s.Milestone(ctx, id, state.Milestone)
			if err != nil {
				return card{}, err
			}
			info.ProofURI = m.Uri
			info.FileHash = common.Hash(m.FileHash).Hex()
		}
		result.Settlement = info
	}
	return result, nil
}

func addCampaignRoutes(mux *http.ServeMux, db *store.Store, source chain.Source) {
	handle := func(pattern string, fn func(context.Context, *http.Request, *chain.Snapshot) (any, error)) {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
			defer cancel()
			if wallet := r.URL.Query().Get("backer"); wallet != "" && !addressPattern.MatchString(wallet) {
				fail(w, 400, "expected backer address with 0x prefix")
				return
			}
			w.Header().Set("Cache-Control", "no-store")
			s, err := source.Open(ctx)
			if err == nil {
				defer s.Close()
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
	handle("GET /api/deployment", func(_ context.Context, _ *http.Request, s *chain.Snapshot) (any, error) { return s.Deployment, nil })
	handle("GET /api/campaigns/{id}", func(ctx context.Context, r *http.Request, s *chain.Snapshot) (any, error) {
		id, ok := new(big.Int).SetString(r.PathValue("id"), 10)
		if !ok || id.Sign() <= 0 || id.BitLen() > 256 || id.String() != r.PathValue("id") {
			return nil, chain.ErrNotFound
		}
		return campaignCard(ctx, db, s, id, r.URL.Query().Get("backer"), true)
	})
	handle("GET /api/campaigns", func(ctx context.Context, r *http.Request, s *chain.Snapshot) (any, error) {
		ids, err := s.IDs(ctx)
		if err != nil {
			return nil, err
		}
		cards := make([]card, 0, len(ids))
		for i := len(ids) - 1; i >= 0; i-- {
			c, err := campaignCard(ctx, db, s, ids[i], r.URL.Query().Get("backer"), false)
			if err != nil {
				return nil, err
			}
			cards = append(cards, c)
		}
		return cards, nil
	})
}
