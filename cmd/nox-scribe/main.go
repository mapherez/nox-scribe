package main

import (
	"context"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/mapherez/nox-scribe/internal/app"
)

func main() {
	dataDir := os.Getenv("NOX_SCRIBE_DATA_DIR")
	if dataDir == "" {
		dataDir = "/data"
	}
	if len(os.Args) > 1 && os.Args[1] == "auth-setup" {
		ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
		defer stop()
		if err := app.Setup(ctx, dataDir); err != nil {
			log.Fatal(err)
		}
		return
	}
	s, err := app.NewServer(dataDir)
	if err != nil {
		log.Fatal(err)
	}
	cleanupCtx, stopCleanup := context.WithCancel(context.Background())
	defer stopCleanup()
	go s.RunFileCleanup(cleanupCtx)
	httpServer := &http.Server{Addr: listenAddress(), Handler: s.Routes(), ReadHeaderTimeout: 10 * time.Second}
	log.Printf("nox-scribe listening on %s", httpServer.Addr)
	if err = httpServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}
func listenAddress() string {
	if v := os.Getenv("NOX_SCRIBE_LISTEN_ADDR"); v != "" {
		return v
	}
	return ":8080"
}
