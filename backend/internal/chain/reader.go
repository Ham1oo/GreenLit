// Package chain reads one confirmed snapshot of the configured GreenLit deployment.
package chain

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"os"
	"sort"

	ethereum "github.com/ethereum/go-ethereum"
	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/core/types"
	"github.com/ethereum/go-ethereum/ethclient"
)

type Deployment struct {
	SupporterPass *struct {
		Address common.Address  `json:"address"`
		ABI     json.RawMessage `json:"abi"`
	} `json:"supporterPass,omitempty"`
	ChainID         uint64          `json:"chainId"`
	Address         common.Address  `json:"address"`
	ABI             json.RawMessage `json:"abi"`
	BlockNumber     uint64          `json:"blockNumber"`
	BlockHash       common.Hash     `json:"blockHash"`
	TransactionHash common.Hash     `json:"transactionHash"`
}

type Source struct{ RPC, Path string }

type Snapshot struct {
	Deployment Deployment
	client     *ethclient.Client
	contract   abi.ABI
	head       *big.Int
	BlockTime  uint64
}

// Reopen the manifest on each request so an atomic local redeployment is visible immediately.
func (s Source) Open(ctx context.Context) (*Snapshot, error) {
	raw, err := os.ReadFile(s.Path)
	if err != nil {
		return nil, err
	}
	var dep Deployment
	if err := json.Unmarshal(raw, &dep); err != nil {
		return nil, err
	}
	contract, err := abi.JSON(bytes.NewReader(dep.ABI))
	if err != nil {
		return nil, err
	}
	client, err := ethclient.DialContext(ctx, s.RPC)
	if err != nil {
		return nil, err
	}
	snap := &Snapshot{Deployment: dep, client: client, contract: contract}
	if err := snap.verify(ctx); err != nil {
		client.Close()
		return nil, err
	}
	return snap, nil
}

func (s *Snapshot) verify(ctx context.Context) error {
	dep := s.Deployment
	id, err := s.client.ChainID(ctx)
	if err != nil {
		return err
	}
	if id.Cmp(new(big.Int).SetUint64(dep.ChainID)) != 0 {
		return errors.New("RPC chain ID differs from deployment")
	}
	receipt, err := s.client.TransactionReceipt(ctx, dep.TransactionHash)
	if err != nil {
		return fmt.Errorf("deployment receipt: %w", err)
	}
	if receipt.Status != 1 || receipt.ContractAddress != dep.Address || receipt.BlockHash != dep.BlockHash || receipt.BlockNumber.Uint64() != dep.BlockNumber {
		return errors.New("deployment receipt mismatch")
	}
	head, err := s.client.HeaderByNumber(ctx, nil)
	if err != nil {
		return err
	}
	s.head = head.Number
	s.BlockTime = head.Time
	return nil
}

func (s *Snapshot) Close() { s.client.Close() }

func (s *Snapshot) IDs(ctx context.Context) ([]*big.Int, error) {
	event, ok := s.contract.Events["CampaignCreated"]
	if !ok {
		return nil, errors.New("CampaignCreated missing from ABI")
	}
	ids := make([]*big.Int, 0)
	err := s.scanCampaignEvents(ctx, [][]common.Hash{{event.ID}}, func(id *big.Int, _ types.Log) error {
		ids = append(ids, id)
		return nil
	})
	return ids, err
}

type AccountCampaign struct {
	ID          *big.Int
	RefundedWei string // Empty before a claim. A confirmed payout can be zero wei.
	RefundTx    string
}

// All four events index the campaign ID and the relevant account in that order.
func (s *Snapshot) AccountCampaigns(ctx context.Context, account common.Address) ([]AccountCampaign, error) {
	events := []common.Hash{}
	for _, name := range []string{"CampaignCreated", "Contributed", "Referred", "Refunded"} {
		if event, ok := s.contract.Events[name]; ok {
			events = append(events, event.ID)
		}
	}
	if _, ok := s.contract.Events["CampaignCreated"]; !ok {
		return nil, errors.New("CampaignCreated missing from ABI")
	}
	topics := [][]common.Hash{events, nil, {common.BytesToHash(account.Bytes())}}
	refund := s.contract.Events["Refunded"]
	byID := make(map[string]AccountCampaign)
	err := s.scanCampaignEvents(ctx, topics, func(id *big.Int, entry types.Log) error {
		key := id.String()
		item := byID[key]
		item.ID = id
		if entry.Topics[0] == refund.ID {
			if len(entry.Data) != 32 {
				return errors.New("invalid Refunded amount")
			}
			item.RefundedWei = new(big.Int).SetBytes(entry.Data).String()
			item.RefundTx = entry.TxHash.Hex()
		}
		byID[key] = item
		return nil
	})
	if err != nil {
		return nil, err
	}
	items := make([]AccountCampaign, 0, len(byID))
	for _, item := range byID {
		items = append(items, item)
	}
	sort.Slice(items, func(i, j int) bool { return items[i].ID.Cmp(items[j].ID) > 0 })
	return items, nil
}

// History is read from the same deployment and upper block as the state calls.
// No browser storage is used to infer payments or accepted milestones.
type Event struct {
	Name        string `json:"name"`
	Transaction string `json:"transaction"`
	Block       uint64 `json:"block"`
	Time        uint64 `json:"time"`
	Milestone   *uint8 `json:"milestone,omitempty"`
	Account     string `json:"account,omitempty"`
	AmountWei   string `json:"amountWei,omitempty"`
	WindowEnd   string `json:"windowEnd,omitempty"`
	Reason      *uint8 `json:"reason,omitempty"`
}

func (s *Snapshot) History(ctx context.Context, id *big.Int) ([]Event, error) {
	topics := []common.Hash{}
	for _, name := range []string{"Finalized", "ProofSubmitted", "Disputed", "MilestoneReleased", "Cancelled", "Refunded", "StakeWithdrawn", "ReleasedWithdrawn"} {
		event, ok := s.contract.Events[name]
		if !ok {
			return nil, fmt.Errorf("%s missing from settlement ABI", name)
		}
		topics = append(topics, event.ID)
	}
	result := []Event{}
	times := map[common.Hash]uint64{}
	err := s.scanCampaignEvents(ctx, [][]common.Hash{topics, {common.BigToHash(id)}}, func(_ *big.Int, log types.Log) error {
		definition, err := s.contract.EventByID(log.Topics[0])
		if err != nil {
			return err
		}
		values := map[string]any{}
		if err := s.contract.UnpackIntoMap(values, definition.Name, log.Data); err != nil {
			return err
		}
		if _, ok := times[log.BlockHash]; !ok {
			header, err := s.client.HeaderByHash(ctx, log.BlockHash)
			if err != nil {
				return err
			}
			times[log.BlockHash] = header.Time
		}
		event := Event{Name: definition.Name, Transaction: log.TxHash.Hex(), Block: log.BlockNumber, Time: times[log.BlockHash]}
		switch definition.Name {
		case "ProofSubmitted", "Disputed", "MilestoneReleased", "Cancelled":
			if len(log.Topics) < 3 {
				return errors.New("missing milestone topic")
			}
			index := uint8(log.Topics[2].Big().Uint64())
			event.Milestone = &index
		case "Refunded", "StakeWithdrawn", "ReleasedWithdrawn":
			if len(log.Topics) < 3 {
				return errors.New("missing account topic")
			}
			event.Account = common.BytesToAddress(log.Topics[2].Bytes()).Hex()
		}
		if definition.Name == "Disputed" {
			if len(log.Topics) < 4 {
				return errors.New("missing dispute account")
			}
			event.Account = common.BytesToAddress(log.Topics[3].Bytes()).Hex()
			reason := values["reason"].(uint8)
			event.Reason = &reason
		}
		if amount, ok := values["amount"].(*big.Int); ok {
			event.AmountWei = amount.String()
		}
		if weight, ok := values["weight"].(*big.Int); ok {
			event.AmountWei = weight.String()
		}
		if end, ok := values["windowEnd"].(*big.Int); ok {
			event.WindowEnd = end.String()
		}
		result = append(result, event)
		return nil
	})
	return result, err
}

func (s *Snapshot) scanCampaignEvents(ctx context.Context, topics [][]common.Hash, visit func(*big.Int, types.Log) error) error {
	for first := s.Deployment.BlockNumber; first <= s.head.Uint64(); {
		last := min(first+999, s.head.Uint64())
		logs, err := s.client.FilterLogs(ctx, ethereum.FilterQuery{
			FromBlock: new(big.Int).SetUint64(first), ToBlock: new(big.Int).SetUint64(last),
			Addresses: []common.Address{s.Deployment.Address}, Topics: topics,
		})
		if err != nil {
			return err
		}
		for _, log := range logs {
			if len(log.Topics) < 2 {
				return errors.New("campaign event has no indexed ID")
			}
			if err := visit(log.Topics[1].Big(), log); err != nil {
				return err
			}
		}
		first = last + 1
	}
	return nil
}

func (s *Snapshot) read(ctx context.Context, result any, method string, args ...any) error {
	data, err := s.contract.Pack(method, args...)
	if err != nil {
		return err
	}
	out, err := s.client.CallContract(ctx, ethereum.CallMsg{To: &s.Deployment.Address, Data: data}, s.head)
	if err != nil {
		return err
	}
	return s.contract.UnpackIntoInterface(result, method, out)
}

type Campaign struct {
	Author       common.Address
	Goal         *big.Int
	Deadline     uint64
	MetadataHash [32]byte
	Raised       *big.Int
}

var ErrNotFound = errors.New("campaign not found")

func (s *Snapshot) Campaign(ctx context.Context, id *big.Int) (Campaign, error) {
	var c Campaign
	if err := s.read(ctx, &c, "getCampaign", id); err != nil {
		return c, err
	}
	if c.Author == (common.Address{}) {
		return c, ErrNotFound
	}
	return c, nil
}

func (s *Snapshot) Contribution(ctx context.Context, id *big.Int, backer common.Address) (*big.Int, error) {
	var amount *big.Int
	err := s.read(ctx, &amount, "getBackerInfo", id, backer)
	return amount, err
}

type Supporter struct {
	Backers     *big.Int
	Number      *big.Int
	Invitations *big.Int
	Referrer    common.Address
	TokenId     *big.Int
	Tier        uint8
}

func (s *Snapshot) Supporter(ctx context.Context, id *big.Int, viewer common.Address) (*Supporter, error) {
	if _, ok := s.contract.Methods["getSupporter"]; !ok {
		return nil, nil
	}
	var result Supporter
	err := s.read(ctx, &result, "getSupporter", id, viewer)
	return &result, err
}

// Settlement reads the action state from the same block as the funding totals.
// Older deployment manifests only support viewing campaigns and contributions.
type Settlement struct {
	Status       uint8
	Milestone    uint8
	ProofDue     *big.Int
	WindowEnd    *big.Int
	Withdrawable *big.Int
	Stake        *big.Int
	RefundWei    *big.Int
	CanRefund    bool
	HasDisputed  bool
}

func (s *Snapshot) Settlement(ctx context.Context, id *big.Int, viewer common.Address) (*Settlement, error) {
	if _, ok := s.contract.Methods["getSettlement"]; !ok {
		return nil, nil
	}
	var state Settlement
	if err := s.read(ctx, &state, "getSettlement", id, viewer); err != nil {
		return nil, err
	}
	return &state, nil
}

type Milestone struct {
	Share          uint16
	Uri            string
	FileHash       [32]byte
	DisputedWeight *big.Int
}

func (s *Snapshot) Milestone(ctx context.Context, id *big.Int, index uint8) (Milestone, error) {
	var m Milestone
	err := s.read(ctx, &m, "getMilestone", id, new(big.Int).SetUint64(uint64(index)))
	return m, err
}

type Terms struct {
	Origin          uint8
	SilverThreshold *big.Int
	GoldThreshold   *big.Int
}

func (s *Snapshot) Terms(ctx context.Context, id *big.Int) (*Terms, error) {
	if _, ok := s.contract.Methods["terms"]; !ok {
		return nil, nil
	}
	var t Terms
	err := s.read(ctx, &t, "terms", id)
	return &t, err
}

// Public settlements getter includes lifetime credits and claimed refunds.
type Ledger struct {
	Status           uint8
	CurrentMilestone uint8
	ProofDue         *big.Int
	WindowEnd        *big.Int
	Released         *big.Int
	Withdrawable     *big.Int
	RefundPool       *big.Int
	RefundBase       *big.Int
	Refunded         *big.Int
	Claimants        *big.Int
}

func (s *Snapshot) Ledger(ctx context.Context, id *big.Int) (Ledger, error) {
	var l Ledger
	err := s.read(ctx, &l, "settlements", id)
	return l, err
}

func (s *Snapshot) Milestones(ctx context.Context, id *big.Int) ([]Milestone, error) {
	var count *big.Int
	if err := s.read(ctx, &count, "milestoneCount", id); err != nil {
		return nil, err
	}
	result := make([]Milestone, count.Uint64())
	for i := range result {
		m, err := s.Milestone(ctx, id, uint8(i))
		if err != nil {
			return nil, err
		}
		result[i] = m
	}
	return result, nil
}
