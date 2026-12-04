package chain

import (
	"context"
	"math/big"
	"slices"
	"strings"
	"testing"

	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/common/hexutil"
	"github.com/ethereum/go-ethereum/core/types"
	"github.com/ethereum/go-ethereum/ethclient"
	"github.com/ethereum/go-ethereum/rpc"
)

type logFilter struct {
	FromBlock hexutil.Uint64
	ToBlock   hexutil.Uint64
	Address   []common.Address
	Topics    [][]common.Hash
}

type logReader struct {
	batches [][]types.Log
	queries []logFilter
}

func (r *logReader) GetLogs(filter logFilter) []types.Log {
	r.queries = append(r.queries, filter)
	batch := r.batches[0]
	r.batches = r.batches[1:]
	return batch
}

func TestAccountCampaigns(t *testing.T) {
	contract, err := abi.JSON(strings.NewReader(`[
		{"type":"event","name":"CampaignCreated","inputs":[{"type":"uint256"},{"type":"address"},{"type":"bytes32"}]},
		{"type":"event","name":"Contributed","inputs":[{"type":"uint256"},{"type":"address"},{"type":"uint256"}]},
		{"type":"event","name":"Referred","inputs":[{"type":"uint256"},{"type":"address"},{"type":"address"}]},
		{"type":"event","name":"Refunded","inputs":[{"type":"uint256"},{"type":"address"},{"type":"uint256"}]}
	]`))
	if err != nil {
		t.Fatal(err)
	}
	account := common.HexToAddress("0x42")
	indexedAccount := common.BytesToHash(account.Bytes())
	entry := func(name string, id int64, amount int64) types.Log {
		return types.Log{Topics: []common.Hash{contract.Events[name].ID, common.BigToHash(big.NewInt(id)), indexedAccount},
			Data: common.LeftPadBytes(big.NewInt(amount).Bytes(), 32)}
	}
	reader := &logReader{batches: [][]types.Log{
		{entry("Contributed", 2, 10), entry("Contributed", 2, 15), entry("Contributed", 3, 1)},
		{entry("Refunded", 2, 17), entry("Refunded", 3, 0), entry("CampaignCreated", 4, 0)},
	}}
	server := rpc.NewServer()
	if err := server.RegisterName("eth", reader); err != nil {
		t.Fatal(err)
	}
	defer server.Stop()
	dep := Deployment{Address: common.HexToAddress("0x1234"), BlockNumber: 7}
	s := Snapshot{Deployment: dep, head: big.NewInt(1007), client: ethclient.NewClient(rpc.DialInProc(server)), contract: contract}
	defer s.Close()
	items, err := s.AccountCampaigns(context.Background(), account)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 3 || items[0].ID.Int64() != 4 || items[0].RefundedWei != "" ||
		items[1].ID.Int64() != 3 || items[1].RefundedWei != "0" || items[2].ID.Int64() != 2 || items[2].RefundedWei != "17" {
		t.Fatalf("unexpected campaign history: %+v", items)
	}
	if len(reader.queries) != 2 || reader.queries[0].FromBlock != 7 || reader.queries[0].ToBlock != 1006 ||
		reader.queries[1].FromBlock != 1007 || reader.queries[1].ToBlock != 1007 {
		t.Fatalf("unexpected block ranges: %+v", reader.queries)
	}
	for _, q := range reader.queries {
		if !slices.Equal(q.Address, []common.Address{dep.Address}) || len(q.Topics) != 3 ||
			len(q.Topics[1]) != 0 || !slices.Equal(q.Topics[2], []common.Hash{indexedAccount}) {
			t.Fatalf("unexpected account or deployment filter: %+v", q)
		}
		for _, event := range contract.Events {
			if !slices.Contains(q.Topics[0], event.ID) {
				t.Errorf("missing %s event", event.Name)
			}
		}
	}
}

func (r *logReader) GetBlockByHash(_ common.Hash, _ bool) *types.Header {
	return &types.Header{Number: big.NewInt(12), Difficulty: big.NewInt(0), Time: 1796400000, Extra: []byte{}}
}

func TestSettlementHistory(t *testing.T) {
	contract, err := abi.JSON(strings.NewReader(`[
		{"type":"event","name":"Finalized","inputs":[{"name":"id","type":"uint256","indexed":true},{"name":"status","type":"uint8"}]},
		{"type":"event","name":"ProofSubmitted","inputs":[{"name":"id","type":"uint256","indexed":true},{"name":"milestone","type":"uint8","indexed":true},{"name":"uri","type":"string"},{"name":"fileHash","type":"bytes32"},{"name":"windowEnd","type":"uint256"}]},
		{"type":"event","name":"Disputed","inputs":[{"name":"id","type":"uint256","indexed":true},{"name":"milestone","type":"uint8","indexed":true},{"name":"backer","type":"address","indexed":true},{"name":"reason","type":"uint8"},{"name":"weight","type":"uint256"}]},
		{"type":"event","name":"MilestoneReleased","inputs":[{"name":"id","type":"uint256","indexed":true},{"name":"milestone","type":"uint8","indexed":true},{"name":"amount","type":"uint256"},{"name":"status","type":"uint8"}]},
		{"type":"event","name":"Cancelled","inputs":[{"name":"id","type":"uint256","indexed":true},{"name":"milestone","type":"uint8","indexed":true},{"name":"refundPool","type":"uint256"},{"name":"refundBase","type":"uint256"}]},
		{"type":"event","name":"Refunded","inputs":[{"name":"id","type":"uint256","indexed":true},{"name":"backer","type":"address","indexed":true},{"name":"amount","type":"uint256"}]},
		{"type":"event","name":"StakeWithdrawn","inputs":[{"name":"id","type":"uint256","indexed":true},{"name":"author","type":"address","indexed":true},{"name":"amount","type":"uint256"}]},
		{"type":"event","name":"ReleasedWithdrawn","inputs":[{"name":"id","type":"uint256","indexed":true},{"name":"author","type":"address","indexed":true},{"name":"amount","type":"uint256"}]}
	]`))
	if err != nil {
		t.Fatal(err)
	}
	id := big.NewInt(9)
	account := common.HexToAddress("0x42")
	entry := func(name string, indexed []common.Hash, args ...any) types.Log {
		event := contract.Events[name]
		data, err := event.Inputs.NonIndexed().Pack(args...)
		if err != nil {
			t.Fatal(err)
		}
		return types.Log{Topics: append([]common.Hash{event.ID, common.BigToHash(id)}, indexed...), Data: data,
			BlockNumber: 12, BlockHash: common.HexToHash("0x12"), TxHash: common.HexToHash("0x123")}
	}
	reader := &logReader{batches: [][]types.Log{{
		entry("ProofSubmitted", []common.Hash{{}}, "https://example.org/proof", [32]byte{1}, big.NewInt(1796400120)),
		entry("Disputed", []common.Hash{{}, common.BytesToHash(account.Bytes())}, uint8(2), big.NewInt(30)),
		entry("Refunded", []common.Hash{common.BytesToHash(account.Bytes())}, big.NewInt(0)),
	}}}
	server := rpc.NewServer()
	if err := server.RegisterName("eth", reader); err != nil {
		t.Fatal(err)
	}
	defer server.Stop()
	s := Snapshot{Deployment: Deployment{Address: common.HexToAddress("0x1234"), BlockNumber: 7}, head: big.NewInt(12), client: ethclient.NewClient(rpc.DialInProc(server)), contract: contract}
	defer s.Close()
	events, err := s.History(context.Background(), id)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 3 || events[0].WindowEnd != "1796400120" || events[0].Milestone == nil || *events[0].Milestone != 0 ||
		events[1].Account != account.Hex() || events[1].AmountWei != "30" || events[1].Reason == nil || *events[1].Reason != 2 ||
		events[2].AmountWei != "0" || events[2].Account != account.Hex() || events[2].Transaction != common.HexToHash("0x123").Hex() || events[2].Time != 1796400000 {
		t.Fatalf("unexpected decoded history: %+v", events)
	}
	q := reader.queries[0]
	if q.FromBlock != 7 || q.ToBlock != 12 || !slices.Equal(q.Address, []common.Address{s.Deployment.Address}) ||
		len(q.Topics) != 2 || !slices.Equal(q.Topics[1], []common.Hash{common.BigToHash(id)}) {
		t.Fatalf("history is not scoped to campaign snapshot: %+v", q)
	}
}
