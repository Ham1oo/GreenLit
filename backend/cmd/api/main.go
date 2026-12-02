package main

import (
	"log"
	"net/http"
	"os"
	"time"

	"greenlit/backend/internal/chain"
	"greenlit/backend/internal/httpapi"
	"greenlit/backend/internal/store"
)

func main() {
	path := os.Getenv("DB_PATH")
	if path == "" {
		path = "greenlit.sqlite"
	}
	db, err := store.Open(path)
	if err != nil {
		log.Fatal(err)
	}
	defer db.Close()
	rpc := os.Getenv("RPC_URL")
	if rpc == "" {
		rpc = "http://127.0.0.1:8545"
	}
	deployment := os.Getenv("DEPLOYMENT_PATH")
	if deployment == "" {
		deployment = "../deployments/local.json"
	}
	srv := &http.Server{Addr: ":8080", Handler: httpapi.Handler(db, chain.Source{RPC: rpc, Path: deployment}), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second}
	log.Print("GreenLit API listening on :8080")
	log.Fatal(srv.ListenAndServe())
}
