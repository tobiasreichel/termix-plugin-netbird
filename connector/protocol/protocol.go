// Package protocol is the localhost socket between Termix and the embedded
// NetBird node. It does not import NetBird.
package protocol

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"strconv"
	"strings"
	"time"
)

// Status is this server's node, without the rest of the mesh.
type Status struct {
	Registered bool   `json:"registered"`
	Connected  bool   `json:"connected"`
	IP         string `json:"ip,omitempty"`
	FQDN       string `json:"fqdn,omitempty"`
	Error      string `json:"error,omitempty"`
}

// DialFunc opens a TCP connection through the userspace network.
type DialFunc func(ctx context.Context, ip string, port int) (net.Conn, error)

// Serve accepts localhost connections until the listener closes.
func Serve(ln net.Listener, status func() Status, dial DialFunc) error {
	for {
		conn, err := ln.Accept()
		if err != nil {
			return err
		}
		go Handle(conn, status, dial)
	}
}

// Handle reads one command. STATUS answers with JSON. DIAL splices the
// connection after a single OK line.
func Handle(conn net.Conn, status func() Status, dial DialFunc) {
	defer conn.Close()
	reader := bufio.NewReaderSize(conn, 256)
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	line, err := reader.ReadString('\n')
	if err != nil {
		return
	}
	_ = conn.SetReadDeadline(time.Time{})
	line = strings.TrimSpace(line)
	if line == "STATUS" {
		body, err := json.Marshal(status())
		if err != nil {
			return
		}
		_, _ = fmt.Fprintf(conn, "%s\n", body)
		return
	}

	ip, port, ok := parseDial(line)
	if !ok {
		_, _ = io.WriteString(conn, "ERR bad dial\n")
		return
	}
	// reader keeps any SSH bytes that arrived in the same packet as the command.
	dialCtx, dialCancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer dialCancel()
	peer, err := dial(dialCtx, ip, port)
	if err != nil {
		_, _ = fmt.Fprintf(conn, "ERR %s\n", oneLine(err.Error()))
		return
	}
	defer peer.Close()
	if _, err := io.WriteString(conn, "OK\n"); err != nil {
		return
	}
	done := make(chan struct{}, 2)
	go func() {
		_, _ = io.Copy(peer, reader)
		_ = peer.Close()
		done <- struct{}{}
	}()
	go func() {
		_, _ = io.Copy(conn, peer)
		done <- struct{}{}
	}()
	<-done
}

func parseDial(line string) (string, int, bool) {
	fields := strings.Fields(line)
	if len(fields) != 3 || fields[0] != "DIAL" {
		return "", 0, false
	}
	ip := net.ParseIP(fields[1])
	if ip == nil || ip.To4() == nil {
		return "", 0, false
	}
	port, err := strconv.Atoi(fields[2])
	if err != nil || port < 1 || port > 65535 {
		return "", 0, false
	}
	return ip.String(), port, true
}

func oneLine(text string) string {
	text = strings.Join(strings.Fields(text), " ")
	if len(text) > 180 {
		text = text[:180]
	}
	if text == "" {
		return "dial failed"
	}
	return text
}
