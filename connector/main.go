// Command termix-netbird is the NetBird node that runs inside Termix.
// It uses NetBird's embed client in userspace mode, so it does not need root
// or a separate NetBird install. The Termix plugin talks to it on localhost.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"net"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/netbirdio/netbird/client/embed"
	"github.com/tobiasreichel/termix-plugin-netbird/connector/protocol"
)

func main() {
	if len(os.Args) < 2 || os.Args[1] != "serve" {
		fmt.Fprintln(os.Stderr, "usage: termix-netbird serve --state DIR --management-url URL --hostname NAME [--setup-key-file FILE] [--replace]")
		os.Exit(2)
	}
	fs := flag.NewFlagSet("serve", flag.ExitOnError)
	state := fs.String("state", "", "directory for this node's identity")
	management := fs.String("management-url", "", "NetBird management URL")
	hostname := fs.String("hostname", "", "name of this node")
	keyFile := fs.String("setup-key-file", "", "file containing a setup key")
	replace := fs.Bool("replace", false, "forget the saved identity and enroll again")
	_ = fs.Parse(os.Args[2:])

	if err := serve(*state, *management, *hostname, *keyFile, *replace); err != nil {
		fmt.Fprintln(os.Stderr, redact(err.Error(), ""))
		os.Exit(1)
	}
}

func serve(state, management, hostname, keyFile string, replace bool) error {
	if state == "" || management == "" || hostname == "" {
		return fmt.Errorf("state, management URL and hostname are required")
	}
	if err := os.MkdirAll(state, 0o700); err != nil {
		return err
	}
	configPath := filepath.Join(state, "config.json")
	statePath := filepath.Join(state, "state.json")
	if replace {
		_ = os.Remove(configPath)
		_ = os.Remove(statePath)
	}

	secret := ""
	opts := embed.Options{
		DeviceName:          hostname,
		ManagementURL:       management,
		ConfigPath:          configPath,
		StatePath:           statePath,
		LogLevel:            "error",
		LogOutput:           os.Stderr,
		DisableClientRoutes: true,
		BlockInbound:        true,
		BlockLANAccess:      true,
	}
	if key := savedPrivateKey(configPath); key != "" {
		opts.PrivateKey = key
	} else if keyFile != "" {
		body, err := os.ReadFile(keyFile)
		if err != nil {
			return err
		}
		secret = strings.TrimSpace(string(body))
		if secret == "" {
			return fmt.Errorf("setup key file is empty")
		}
		opts.SetupKey = secret
	} else {
		return fmt.Errorf("no setup key and no saved identity")
	}

	client, err := embed.New(opts)
	if err != nil {
		return fmt.Errorf("%s", redact(err.Error(), secret))
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return err
	}
	defer ln.Close()

	node := &running{client: client, secret: secret}
	fmt.Printf("LISTENING %s\n", ln.Addr().String())
	_ = os.Stdout.Sync()

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	go node.start()

	errCh := make(chan error, 1)
	go func() {
		errCh <- protocol.Serve(ln, node.status, node.dial)
	}()

	select {
	case <-ctx.Done():
		_ = ln.Close()
		shut, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = node.stop(shut)
		return nil
	case err := <-errCh:
		if errors.Is(err, net.ErrClosed) {
			return nil
		}
		return err
	}
}

type running struct {
	mu      sync.Mutex
	client  *embed.Client
	secret  string
	started bool
	failed  string
}

func (n *running) start() {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	err := n.client.Start(ctx)
	n.mu.Lock()
	defer n.mu.Unlock()
	if err != nil {
		n.failed = redact(err.Error(), n.secret)
		return
	}
	n.started = true
}

func (n *running) stop(ctx context.Context) error {
	n.mu.Lock()
	started := n.started
	n.mu.Unlock()
	if !started {
		return nil
	}
	return n.client.Stop(ctx)
}

func (n *running) status() protocol.Status {
	n.mu.Lock()
	started := n.started
	failed := n.failed
	n.mu.Unlock()
	if !started {
		return protocol.Status{Error: failed}
	}
	full, err := n.client.Status()
	if err != nil {
		return protocol.Status{Registered: true, Error: redact(err.Error(), n.secret)}
	}
	ip := full.LocalPeerState.IP
	if cut := strings.IndexByte(ip, '/'); cut >= 0 {
		ip = ip[:cut]
	}
	fqdn := strings.TrimSpace(full.LocalPeerState.FQDN)
	return protocol.Status{
		Registered: true,
		Connected:  full.ManagementState.Connected && ip != "",
		IP:         ip,
		FQDN:       fqdn,
	}
}

func (n *running) dial(ctx context.Context, ip string, port int) (net.Conn, error) {
	n.mu.Lock()
	started := n.started
	n.mu.Unlock()
	if !started {
		return nil, fmt.Errorf("this server is not on NetBird yet")
	}
	return n.client.Dial(ctx, "tcp", net.JoinHostPort(ip, fmt.Sprintf("%d", port)))
}

func savedPrivateKey(path string) string {
	body, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	var cfg struct {
		PrivateKey string
	}
	if json.Unmarshal(body, &cfg) != nil {
		return ""
	}
	return strings.TrimSpace(cfg.PrivateKey)
}

func redact(text, secret string) string {
	if secret != "" {
		text = strings.ReplaceAll(text, secret, "[setup key]")
	}
	text = strings.Join(strings.Fields(text), " ")
	if len(text) > 240 {
		text = text[:240]
	}
	return text
}
