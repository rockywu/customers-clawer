// Local Docker forwarding preserves application loopback bindings and leaves TLS
// termination inside the control service.
package main

import (
	"io"
	"log"
	"net"
	"os"
	"strings"
	"time"
)

func main() {
	if len(os.Args) < 3 {
		log.Fatal("expected listen or check and one or more ports")
	}
	switch os.Args[1] {
	case "check":
		for _, port := range os.Args[2:] {
			conn, err := dial(port)
			if err != nil {
				log.Fatal(err)
			}
			_ = conn.Close()
		}
	case "listen":
		for _, pair := range os.Args[2:] {
			from, to, ok := strings.Cut(pair, ":")
			if !ok {
				log.Fatal("expected publishedPort:loopbackPort")
			}
			listener, err := net.Listen("tcp4", "0.0.0.0:"+from)
			if err != nil {
				log.Fatal(err)
			}
			go serve(listener, to)
		}
		select {}
	default:
		log.Fatal("expected listen or check")
	}
}

func dial(port string) (*net.TCPConn, error) {
	conn, err := net.DialTimeout("tcp4", "127.0.0.1:"+port, 2*time.Second)
	if err != nil {
		return nil, err
	}
	return conn.(*net.TCPConn), nil
}

func serve(listener net.Listener, target string) {
	for {
		conn, err := listener.Accept()
		if err != nil {
			log.Fatal(err)
		}
		go proxy(conn.(*net.TCPConn), target)
	}
}

func proxy(client *net.TCPConn, port string) {
	defer client.Close()
	server, err := dial(port)
	if err != nil {
		return
	}
	defer server.Close()
	done := make(chan struct{})
	go func() {
		_, _ = io.Copy(server, client)
		_ = server.CloseWrite()
		close(done)
	}()
	_, _ = io.Copy(client, server)
	_ = client.CloseWrite()
	<-done
}
