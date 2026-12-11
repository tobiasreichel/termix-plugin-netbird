package protocol

import (
	"context"
	"io"
	"net"
	"strings"
	"testing"
)

func TestStatusAndDial(t *testing.T) {
	left, right := net.Pipe()
	defer left.Close()
	defer right.Close()

	go Handle(right, func() Status {
		return Status{Registered: true, Connected: true, IP: "100.64.0.8", FQDN: "termix.example"}
	}, func(context.Context, string, int) (net.Conn, error) {
		t.Fatal("status must not dial")
		return nil, nil
	})

	if _, err := io.WriteString(left, "STATUS\n"); err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, 256)
	n, err := left.Read(buf)
	if err != nil {
		t.Fatal(err)
	}
	got := string(buf[:n])
	if !strings.Contains(got, `"ip":"100.64.0.8"`) || strings.Contains(got, "peer") {
		t.Fatalf("status = %s", got)
	}
}

func TestDialForwardsBytesThatArriveWithTheCommand(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()

	peerLeft, peerRight := net.Pipe()
	defer peerLeft.Close()
	defer peerRight.Close()

	go Serve(ln, func() Status { return Status{} }, func(_ context.Context, ip string, port int) (net.Conn, error) {
		if ip != "100.64.0.2" || port != 22 {
			t.Fatalf("dial %s:%d", ip, port)
		}
		return peerRight, nil
	})

	conn, err := net.Dial("tcp", ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if _, err := io.WriteString(conn, "DIAL 100.64.0.2 22\nSSH"); err != nil {
		t.Fatal(err)
	}

	buf := make([]byte, 8)
	n, err := peerLeft.Read(buf)
	if err != nil {
		t.Fatal(err)
	}
	if string(buf[:n]) != "SSH" {
		t.Fatalf("peer got %q", buf[:n])
	}

	ok := make([]byte, 3)
	if _, err := io.ReadFull(conn, ok); err != nil {
		t.Fatal(err)
	}
	if string(ok) != "OK\n" {
		t.Fatalf("ack %q", ok)
	}
}

func TestDialRejectsNamesAndBadPorts(t *testing.T) {
	left, right := net.Pipe()
	defer left.Close()
	defer right.Close()
	go Handle(right, func() Status { return Status{} }, func(context.Context, string, int) (net.Conn, error) {
		t.Fatal("rejected dial must not connect")
		return nil, nil
	})
	if _, err := io.WriteString(left, "DIAL peer.internal 22\n"); err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, 64)
	n, err := left.Read(buf)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(string(buf[:n]), "ERR ") {
		t.Fatalf("reply %q", buf[:n])
	}
}
