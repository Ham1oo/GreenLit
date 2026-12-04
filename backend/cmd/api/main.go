package main

import (
	"context"
	"greenlit/backend/internal/notifications"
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
	rawOrigin := os.Getenv("APP_ORIGIN")
	if rawOrigin == "" {
		rawOrigin = "http://127.0.0.1:5173"
	}
	origin, err := httpapi.ParseOrigin(rawOrigin)
	if err != nil {
		log.Fatal(err)
	}
	source := chain.Source{RPC: rpc, Path: deployment, RegistryPath: os.Getenv("DEPLOYMENT_REGISTRY_PATH"), CreationKey: os.Getenv("CREATION_DEPLOYMENT_KEY")}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go notifications.Run(ctx, db, source)
	srv := &http.Server{Addr: ":8080", Handler: httpapi.Handler(db, source, origin), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second}
	log.Print("GreenLit API listening on :8080")
	log.Fatal(srv.ListenAndServe())
}
