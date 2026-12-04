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
