// Standalone script service. It neither reads the model key nor exposes model routes.
package main

import (
	"customers-clawer/service/internal/control"
	"flag"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"time"
)

func main() {
	home, err := os.UserHomeDir()
	if err != nil {
		log.Fatal(err)
	}
	secrets := filepath.Join(home, ".config", "codex", "secrets")
	scripts := flag.String("scripts", "scripts", "versioned script directory")
	storage := flag.String("db", filepath.Join(home, ".customers-clawer", "control.db"), "task database")
	signing := flag.String("signing-key", filepath.Join(secrets, "customers-clawer-signing.pem"), "Ed25519 PKCS8 PEM")
	registry := flag.String("devices", filepath.Join(secrets, "customers-clawer-devices.json"), "enrolled device registry")
	flag.Parse()
	if err := os.MkdirAll(filepath.Dir(*storage), 0700); err != nil {
		log.Fatal(err)
	}
	handler, err := control.Open(*scripts, *storage, *signing, *registry)
	if err != nil {
		log.Fatal(err)
	}

	api := http.Server{Addr: "127.0.0.1:17837", Handler: handler, ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout: 10 * time.Second, WriteTimeout: 10 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 16 << 10}
	log.Printf("Customers Clawer control http://%s", api.Addr)
	err = api.ListenAndServe()
	if closeErr := handler.Close(); closeErr != nil {
		log.Print(closeErr)
	}
	if err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}
