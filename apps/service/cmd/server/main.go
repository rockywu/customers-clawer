package main

import (
	"customers-clawer/service"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

func secret(name, filename string) string {
	v := strings.TrimSpace(os.Getenv(name))
	if v == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			log.Fatal("无法定位用户目录")
		}
		path := filepath.Join(home, ".config", "codex", "secrets", filename)
		data, err := os.ReadFile(path)
		if err != nil {
			log.Fatalf("请配置 %s 或 %s", name, path)
		}
		v = strings.TrimSpace(string(data))
	}
	if len(v) < 32 || strings.ContainsAny(v, " \r\n\t") {
		log.Fatalf("%s 格式不合法", name)
	}
	return v
}

func main() {
	key := secret("MINIMAX_API_KEY", "customers-clawer-minimax")
	token := secret("CUSTOMERS_CLAWER_TOKEN", "customers-clawer-service-token")
	if key == token {
		log.Fatal("服务令牌须独立于 MiniMax 密钥")
	}
	api := &http.Server{
		Addr:              "127.0.0.1:17836",
		Handler:           service.NewHandler(service.NewMiniMax(key), token),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      100 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    16 << 10,
	}
	log.Printf("Customers Clawer http://%s", api.Addr)
	log.Fatal(api.ListenAndServe())
}
