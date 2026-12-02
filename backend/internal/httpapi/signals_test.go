package httpapi

import (
	"context"
	"errors"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/ethereum/go-ethereum/common"
	"greenlit/backend/internal/chain"
	"greenlit/backend/internal/store"
)

// Independent ethers v6 signTypedData vectors for the demo domain.
const testDraftHash = "0xa97f97c6cc56ad53b3c92a44db2caa6302ea1eca787b66d6a4f8f74e0def2ff5"
const testSupporter = "0xED341b370244adbF62a56F1212bF5fBE574eC99D"
const testYes = "0x6d942b0b8445eea6245d69526b784fbeddc2b2701f24906c2decbafe2898a116065e83b1cf9fe67ed7c6648dd35c554895a7c4aff290e01c219707655ec793a51c"
const testNo = "0xc9abd43f2fa1ff907820d9ebe1ba2099480c95a2e981debf0d2e90a1f25bb5b93e10bebb0e6c1585a9f6a1217a0a30e3045b4969de2c411d5afc29d6886b6f621c"

func TestDraftSignals(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "signals.sqlite")
	db, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { db.Close() }()
	d := chain.Deployment{ChainID: 31337, Address: common.HexToAddress("0x1111111111111111111111111111111111111111")}
	otherHash := common.HexToHash("0x02").Hex()
	for _, h := range []string{testDraftHash, otherHash} {
		if err := db.Save(ctx, h, []byte("{}"), common.Hash{}.Hex(), []byte("{}")); err != nil {
			t.Fatal(err)
		}
	}
	input := signalRequest{testDraftHash, testSupporter, testYes}
	var group sync.WaitGroup
	for range 6 {
		group.Go(func() {
			counts, err := draftSignals(ctx, db, d, testDraftHash, &input)
			if err != nil || counts["count"] != 1 {
				t.Errorf("repeat: %v %v", counts, err)
			}
		})
	}
	group.Wait()
	wrongNetwork, wrongContract := d, d
	wrongNetwork.ChainID++
	wrongContract.Address = common.HexToAddress("0x02")
	for _, tc := range []struct {
		d                        chain.Deployment
		hash, address, signature string
		status                   int
	}{
		{wrongNetwork, testDraftHash, testSupporter, testYes, 400},
		{wrongContract, testDraftHash, testSupporter, testYes, 400},
		{d, otherHash, testSupporter, testYes, 400},
		{d, testDraftHash, testSupporter, testNo, 400},
		{d, testDraftHash, d.Address.Hex(), testYes, 400},
		{d, testDraftHash, testSupporter, "0x12", 400},
		{d, common.Hash{}.Hex(), testSupporter, testYes, 404},
	} {
		_, err := draftSignals(ctx, db, tc.d, tc.hash, &signalRequest{tc.hash, tc.address, tc.signature})
		var rejected *requestError
		if !errors.As(err, &rejected) || rejected.status != tc.status {
			t.Fatalf("expected %d, got %v", tc.status, err)
		}
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	db = reopened
	for _, tc := range []struct {
		d    chain.Deployment
		hash string
		want int64
	}{
		{d, testDraftHash, 1}, {wrongNetwork, testDraftHash, 0}, {wrongContract, testDraftHash, 0}, {d, otherHash, 0},
	} {
		count, err := draftSignals(ctx, db, tc.d, tc.hash, nil)
		if err != nil || count["count"] != tc.want {
			t.Fatalf("reopen: %v %v", count, err)
		}
	}
}

func TestSignalRequestLimits(t *testing.T) {
	for _, tc := range []struct {
		body   string
		status int
	}{
		{strings.Repeat("a", 4097), 413}, {"{}{}", 400}, {`{"supporter":"0x00"}`, 400},
		{`{"action":"Say NO","supporter":"` + testSupporter + `"}`, 400},
	} {
		_, err := readSignal(httptest.NewRequest("POST", "/api/signals", strings.NewReader(tc.body)))
		var rejected *requestError
		if !errors.As(err, &rejected) || rejected.status != tc.status {
			t.Fatalf("expected %d, got %v", tc.status, err)
		}
	}
}
