// Standalone script service. It neither reads the model key nor exposes model routes.
package main

import (
	"crypto/tls"
	"customers-clawer/service/internal/control"
	"flag"
	"log"
	"net"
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
	admin := flag.String("admin", filepath.Join(secrets, "customers-clawer-admin.json"), "administrator name and token digest")
	cert := flag.String("tls-cert", filepath.Join(secrets, "customers-clawer-tls.crt"), "HTTPS certificate")
	key := flag.String("tls-key", filepath.Join(secrets, "customers-clawer-tls.key"), "HTTPS private key")
	legacy := flag.Bool("dev-v1", false, "only serve legacy protocol on a separate development port and database")
	devAdmin := flag.Bool("dev-admin", false, "enable local password login and the loopback admin website")
	adminHost := flag.String("admin-host", "", "production administrator host including public port")
	password := flag.String("admin-password-file", "", "production administrator password file")
	flag.Parse()
	if (*adminHost != "" || *password != "") && (*legacy || *devAdmin || *adminHost == "" || *password == "") {
		log.Fatal("production mode requires both admin flags and forbids development flags")
	}
	if *legacy && *devAdmin {
		log.Fatal("-dev-admin cannot be combined with -dev-v1")
	}
	if err := os.MkdirAll(filepath.Dir(*storage), 0700); err != nil {
		log.Fatal(err)
	}
	var handler *control.Server
	if *legacy {
		// Development mode cannot silently reuse the controlled signing key or devices.
		if *signing == filepath.Join(secrets, "customers-clawer-signing.pem") || *registry == filepath.Join(secrets, "customers-clawer-devices.json") {
			log.Fatal("-dev-v1 requires separate -signing-key and -devices files")
		}
		handler, err = control.OpenLegacy(*scripts, *storage+".dev-v1", *signing, *registry)
	} else if *adminHost != "" {
		handler, err = control.OpenProduction(*scripts, *storage, *signing, *registry, *password, *adminHost)
	} else {
		handler, err = control.Open(*scripts, *storage, *signing, *registry, *admin)
	}
	if err != nil {
		log.Fatal(err)
	}

	api := http.Server{Addr: "127.0.0.1:17837", Handler: handler, ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout: 10 * time.Second, WriteTimeout: 10 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 16 << 10}
	if *legacy {
		api.Addr = "127.0.0.1:17838"
		log.Printf("DEVELOPMENT ONLY: legacy control http://%s", api.Addr)
		err = api.ListenAndServe()
	} else {
		if *devAdmin {
			web, setupErr := handler.EnableDevAdmin(filepath.Join(secrets, "customers-clawer-dev-admin-password"))
			if setupErr != nil {
				log.Fatal(setupErr)
			}
			if err := handler.EnsureDevUser(filepath.Join(secrets, "customers-clawer-dev-user-password")); err != nil {
				log.Fatal(err)
			}
			listener, listenErr := net.Listen("tcp", control.DevAdminAddr)
			if listenErr != nil {
				log.Fatal(listenErr)
			}
			local := &http.Server{Handler: web, ReadHeaderTimeout: api.ReadHeaderTimeout,
				ReadTimeout: api.ReadTimeout, WriteTimeout: api.WriteTimeout, IdleTimeout: api.IdleTimeout, MaxHeaderBytes: api.MaxHeaderBytes}
			defer local.Close()
			log.Printf("Development admin http://%s/admin/", control.DevAdminAddr)
			go func() {
				if err := local.Serve(listener); err != nil && err != http.ErrServerClosed {
					log.Fatal(err)
				}
			}()
		}
		api.TLSConfig = &tls.Config{MinVersion: tls.VersionTLS12}
		log.Printf("Customers Clawer control https://%s/admin/", api.Addr)
		err = api.ListenAndServeTLS(*cert, *key)
	}
	if closeErr := handler.Close(); closeErr != nil {
		log.Print(closeErr)
	}
	if err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}
