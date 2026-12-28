package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// fakeMachine builds a machine with injected seams, so no test touches the network or disk.
func fakeMachine(over map[string]any) machine {
	m := machine{
		hostname: func() (string, error) { return "test-box", nil },
		interfaces: func() ([]interfaceAddr, error) {
			return []interfaceAddr{
				{Name: "Loopback", IPv4: "127.0.0.1", Loopback: true},
				{Name: "eth0", IPv4: "192.168.1.20", Private: true},
				{Name: "eth0:1", IPv4: "192.168.1.20", Private: true},
				{Name: "wlan0", IPv4: "10.0.0.7", Private: true},
				{Name: "pub", IPv4: "203.0.113.9"},
				{Name: "auto", IPv4: "169.254.1.2", LinkLocal: true},
			}, nil
		},
		listenTCP: func(address string) (io.Closer, error) {
			if strings.HasSuffix(address, ":3430") {
				return nil, errors.New("in use")
			}
			return nopCloser{}, nil
		},
		dialTCP: func(address string, timeout time.Duration) (net.Conn, error) {
			switch address {
			case "1.1.1.1:443", "127.0.0.1:9":
				return fakeConn{}, nil
			}
			if ta, ok := over["conn"].(net.Conn); ok {
				return ta, nil
			}
			return nil, errors.New("refused")
		},
		getenv: func(key string) string {
			return map[string]string{"HTTP_PROXY": "http://user:secret@127.0.0.1:7890", "NO_PROXY": "localhost,10.0.0.0/8"}[key]
		},
		registryProxy: func() (bool, string, string, string, error) {
			return true, "127.0.0.1:7890", "localhost;10.*", "", nil
		},
		stat: func(path string) (bool, bool, error) {
			switch path {
			case exportsDir:
				return true, true, nil
			case filepath.Join(exportsDir, "file.txt"):
				return true, false, nil
			case filepath.Join(exportsDir, "missing"):
				return false, false, nil
			}
			return false, false, nil
		},
		writeFile:  func(path string, data []byte) error { return nil },
		readFile:   func(path string) ([]byte, error) { return []byte("hello"), nil },
		defaultDir: func() string { return exportsDir },
		copyText:   func(text string) error { return nil },
		goos:       "windows",
	}
	return m
}

// exportsDir is an absolute folder on the test system (a drive root on Windows, "/exports" elsewhere).
var exportsDir = filepath.Join(tempRoot(), "exports")

func tempRoot() string {
	if filepath.Separator == '\\' {
		return `C:\magpie-test`
	}
	return ""
}

type nopCloser struct{}

func (nopCloser) Close() error { return nil }

type fakeConn struct{ net.Conn }

func (fakeConn) Close() error                { return nil }
func (fakeConn) SetDeadline(time.Time) error { return nil }
func (fakeConn) Write(b []byte) (int, error) { return len(b), nil }
func (fakeConn) Read(b []byte) (int, error)  { return 0, io.EOF }

func TestLanPrimaryAddressAndAddresses(t *testing.T) {
	c := newCompanion(fakeMachine(nil))
	data, failure := c.handle(request{Type: "lan", Internet: true})
	if failure != nil {
		t.Fatalf("unexpected error: %+v", failure)
	}
	res := data.(lanResult)
	if res.Hostname != "test-box" {
		t.Errorf("hostname = %q", res.Hostname)
	}
	if res.IPv4 != "192.168.1.20" || res.Addresses[0] != "192.168.1.20" {
		t.Errorf("primary = %q, addrs=%v", res.IPv4, res.Addresses)
	}
	if res.Loopback != "127.0.0.1" {
		t.Errorf("loopback = %q", res.Loopback)
	}
	if res.Internet == nil || *res.Internet != true {
		t.Errorf("internet probe not done or false: %v", res.Internet)
	}
	seen := map[string]bool{}
	for _, a := range res.Addresses {
		seen[a] = true
	}
	if !seen["10.0.0.7"] || !seen["203.0.113.9"] {
		t.Errorf("addresses = %v", res.Addresses)
	}
	if seen["169.254.1.2"] || seen["127.0.0.1"] {
		t.Errorf("link-local or loopback listed as LAN: %v", res.Addresses)
	}
	// Duplicates are dropped.
	count := 0
	for _, a := range res.Addresses {
		if a == "192.168.1.20" {
			count++
		}
	}
	if count != 1 {
		t.Errorf("duplicate address kept: %v", res.Addresses)
	}
}

func TestLanInternetNotProbedUnlessAsked(t *testing.T) {
	c := newCompanion(fakeMachine(nil))
	data, _ := c.handle(request{Type: "lan"})
	if res := data.(lanResult); res.Internet != nil {
		t.Errorf("internet should be nil when not asked: %v", *res.Internet)
	}
}

func TestProbeOpenClosedAndInvalid(t *testing.T) {
	c := newCompanion(fakeMachine(nil))
	data, failure := c.handle(request{Type: "probe", Host: "127.0.0.1", Port: 9})
	if failure != nil {
		t.Fatalf("unexpected error: %+v", failure)
	}
	if res := data.(probeResult); !res.Open {
		t.Errorf("expected open, got %+v", res)
	}
	data, failure = c.handle(request{Type: "probe", Host: "127.0.0.1", Port: 65535})
	if failure != nil {
		t.Fatalf("unexpected error: %+v", failure)
	}
	if res := data.(probeResult); res.Open {
		t.Errorf("expected closed, got %+v", res)
	}
	if _, failure = c.handle(request{Type: "probe", Port: 0}); failure == nil || failure.Code != "INPUT_INVALID" {
		t.Errorf("port 0 not refused: %+v", failure)
	}
	if _, failure = c.handle(request{Type: "probe", Host: "bad host!", Port: 80}); failure == nil || failure.Code != "INPUT_INVALID" {
		t.Errorf("bad host not refused: %+v", failure)
	}
}

func TestPortIsFree(t *testing.T) {
	c := newCompanion(fakeMachine(nil))
	data, _ := c.handle(request{Type: "portIsFree", Port: 3430})
	if res := data.(portResult); res.Free {
		t.Errorf("3430 should be in use: %+v", res)
	}
	data, _ = c.handle(request{Type: "portIsFree", Port: 3426})
	if res := data.(portResult); !res.Free {
		t.Errorf("3426 should be free: %+v", res)
	}
	if _, failure := c.handle(request{Type: "portIsFree", Port: 70000}); failure == nil {
		t.Error("out-of-range port not refused")
	}
}

func TestProxyRedactionSource(t *testing.T) {
	c := newCompanion(fakeMachine(nil))
	data, failure := c.handle(request{Type: "proxy"})
	if failure != nil {
		t.Fatalf("unexpected error: %+v", failure)
	}
	res := data.(proxyResult)
	if res.HTTPProxy != "http://user:secret@127.0.0.1:7890" {
		t.Errorf("companion reports raw env; script redacts. got %q", res.HTTPProxy)
	}
	if !res.System.Enabled || res.System.Server != "127.0.0.1:7890" {
		t.Errorf("system proxy = %+v", res.System)
	}
	if res.NoProxy != "localhost,10.0.0.0/8" {
		t.Errorf("noProxy = %q", res.NoProxy)
	}
}

func TestWriteFileBoundsAndNames(t *testing.T) {
	var wrote string
	var wroteData []byte
	m := fakeMachine(nil)
	m.writeFile = func(path string, data []byte) error { wrote = path; wroteData = data; return nil }
	c := newCompanion(m)
	data, failure := c.handle(request{Type: "writeFile", Dir: exportsDir, Name: "out.md", Text: "hello"})
	if failure != nil {
		t.Fatalf("unexpected error: %+v", failure)
	}
	if wrote != filepath.Join(exportsDir, "out.md") || string(wroteData) != "hello" {
		t.Errorf("wrote %q %q", wrote, wroteData)
	}
	if res := data.(map[string]any); res["bytes"] != 5 {
		t.Errorf("bytes = %v", res["bytes"])
	}
	// traversal and separators refused
	for _, name := range []string{"../evil", "a/b", "a\\b", "", ".", "..", "x.", "x ", strings.Repeat("a", 200)} {
		if _, failure := c.handle(request{Type: "writeFile", Dir: exportsDir, Name: name, Text: "x"}); failure == nil || failure.Code != "INPUT_INVALID" {
			t.Errorf("name %q not refused: %+v", name, failure)
		}
	}
	if _, failure := c.handle(request{Type: "writeFile", Dir: exportsDir, Name: "big.md", Text: strings.Repeat("x", maxWrittenBytes+1)}); failure == nil || failure.Code != "INPUT_TOO_LARGE" {
		t.Errorf("oversized text not refused: %+v", failure)
	}
	if _, failure := c.handle(request{Type: "writeFile", Dir: filepath.Join(exportsDir, "missing"), Name: "out.md", Text: "x"}); failure == nil || failure.Code != "NOT_FOUND" {
		t.Errorf("missing dir not refused: %+v", failure)
	}
	// default dir (Downloads) when Dir is empty
	wrote = ""
	if _, failure := c.handle(request{Type: "writeFile", Name: "auto.md", Text: "x"}); failure != nil {
		t.Fatalf("default dir failed: %+v", failure)
	}
	if wrote != filepath.Join(exportsDir, "auto.md") {
		t.Errorf("default dir wrote %q", wrote)
	}
	// a folder chosen as path is refused
	if _, failure := c.handle(request{Type: "writeFile", Path: filepath.Join(exportsDir, "file.txt"), Text: "x"}); failure != nil {
		t.Fatalf("file path refused: %+v", failure)
	}
	if _, failure := c.handle(request{Type: "writeFile", Path: exportsDir, Text: "x"}); failure == nil || failure.Code != "INPUT_INVALID" {
		t.Errorf("folder path not refused: %+v", failure)
	}
}

func TestReadFileBounds(t *testing.T) {
	m := fakeMachine(nil)
	c := newCompanion(m)
	data, failure := c.handle(request{Type: "readFile", Path: filepath.Join(exportsDir, "file.txt")})
	if failure != nil {
		t.Fatalf("unexpected error: %+v", failure)
	}
	if res := data.(map[string]any); res["text"] != "hello" {
		t.Errorf("text = %v", res["text"])
	}
	if _, failure := c.handle(request{Type: "readFile", Path: exportsDir}); failure == nil || failure.Code != "INPUT_INVALID" {
		t.Errorf("folder not refused: %+v", failure)
	}
	if _, failure := c.handle(request{Type: "readFile", Path: filepath.Join(exportsDir, "missing")}); failure == nil || failure.Code != "NOT_FOUND" {
		t.Errorf("missing not refused: %+v", failure)
	}
	m.readFile = func(string) ([]byte, error) { return bytes.Repeat([]byte("x"), maxReadBytes+1), nil }
	c = newCompanion(m)
	if _, failure := c.handle(request{Type: "readFile", Path: filepath.Join(exportsDir, "file.txt")}); failure == nil || failure.Code != "INPUT_TOO_LARGE" {
		t.Errorf("oversize not refused: %+v", failure)
	}
	m.readFile = func(string) ([]byte, error) { return []byte{0xff, 0xfe}, nil }
	c = newCompanion(m)
	if _, failure := c.handle(request{Type: "readFile", Path: filepath.Join(exportsDir, "file.txt")}); failure == nil || failure.Code != "INPUT_INVALID" {
		t.Errorf("non-utf8 not refused: %+v", failure)
	}
}

func TestCopy(t *testing.T) {
	var got string
	m := fakeMachine(nil)
	m.copyText = func(text string) error { got = text; return nil }
	c := newCompanion(m)
	if _, failure := c.handle(request{Type: "copy", Text: "abc"}); failure != nil {
		t.Fatalf("copy failed: %+v", failure)
	}
	if got != "abc" {
		t.Errorf("copied %q", got)
	}
	if _, failure := c.handle(request{Type: "copy"}); failure == nil {
		t.Error("empty copy not refused")
	}
	m.copyText = func(string) error { return errors.New("busy") }
	c = newCompanion(m)
	if _, failure := c.handle(request{Type: "copy", Text: "abc"}); failure == nil || failure.Code != "COPY_FAILED" {
		t.Errorf("clipboard failure not reported: %+v", failure)
	}
}

func TestParseHTTPOriginPorts(t *testing.T) {
	for _, tc := range []struct {
		origin, address, host string
		port                  int
	}{
		{"http://[::1]", "[::1]:80", "::1", 80},
		{"http://[::1]:80", "[::1]:80", "::1", 80},
		{"https://[::1]/", "[::1]:443", "::1", 443},
		{"https://[::1]:443", "[::1]:443", "::1", 443},
		{"https://[2001:db8::2]:8443", "[2001:db8::2]:8443", "2001:db8::2", 8443},
		{"https://example.test", "example.test:443", "example.test", 443},
		{"http://127.0.0.1:3425", "127.0.0.1:3425", "127.0.0.1", 3425},
	} {
		scheme, address, host, port, ok := parseHttpOrigin(tc.origin)
		if !ok || !strings.HasPrefix(tc.origin, scheme+"://") || address != tc.address || host != tc.host || port != tc.port {
			t.Errorf("%s: %q %q %q %d %v", tc.origin, scheme, address, host, port, ok)
		}
	}
	for _, origin := range []string{
		"http://[::1", "http://::1]", "http://::1", "http://[]", "http://[host]", "https://[127.0.0.1]",
		"http://[::1]:", "http://[::1]:0", "http://[::1]:65536", "http://[::1]:+80", "http://[::1]:bad",
		"http://[::1]/path", "https://[::1]?q", "http://user@[::1]", "http://[fe80::1%zone]", "ftp://[::1]",
	} {
		if _, _, _, _, ok := parseHttpOrigin(origin); ok {
			t.Errorf("accepted %q", origin)
		}
	}
}

func TestGatewayProbeHttp(t *testing.T) {
	// A local HTTP server plays the Magpie gateway: /v1/models without a key answers 401 naming Magpie.
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Skip("no local listener:", err)
	}
	defer ln.Close()
	responses := make(chan string, 1)
	go func() {
		for {
			conn, aerr := ln.Accept()
			if aerr != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				buf := make([]byte, 2048)
				_ = c.SetDeadline(time.Now().Add(2 * time.Second))
				_, _ = c.Read(buf)
				_, _ = io.WriteString(c, <-responses)
			}(conn)
		}
	}()
	origin := "http://" + ln.Addr().String()
	c := newCompanion(realMachine)
	for _, tc := range []struct {
		response string
		status   int
		magpie   bool
	}{
		{"401 Unauthorized\r\n\r\n" + `{"error":{"message":"no API key was sent: send a magpie gateway key"}}`, 401, true},
		{"200 OK\r\n\r\n" + `{"data":[]}`, 200, false},
		{"401 Unauthorized\r\n\r\n" + `{"message":"API key required"}`, 401, false},
		{"403 Forbidden\r\n\r\n" + `{"message":"missing x-api-key"}`, 403, false},
	} {
		responses <- "HTTP/1.1 " + tc.response
		data, failure := c.handle(request{Type: "gatewayProbe", Origin: origin})
		if failure != nil {
			t.Fatalf("unexpected error: %+v", failure)
		}
		res := data.(gatewayResult)
		if !res.Reachable || res.Status != tc.status || res.Magpie != tc.magpie {
			t.Fatalf("%s: probe = %+v", tc.response, res)
		}
	}
	// A malformed origin is refused before any dial.
	for _, bad := range []string{"ftp://x", "http://host/path", "http://", "http://a b", "http://x?y=1"} {
		if _, failure := c.handle(request{Type: "gatewayProbe", Origin: bad}); failure == nil || failure.Code != "INPUT_INVALID" {
			t.Errorf("origin %q not refused: %+v", bad, failure)
		}
	}
}

func TestServeRoundTripIdsAndUnknownTypes(t *testing.T) {
	c := newCompanion(fakeMachine(nil))
	var out, errBuf bytes.Buffer
	in := strings.NewReader(strings.Join([]string{
		`{"id":7,"type":"portIsFree","port":3426}`,
		`{"id":"n2","type":"probe","host":"127.0.0.1","port":9}`,
		`{"id":3,"type":"somethingNewer"}`,
		`{"id":4,"type":"portIsFree","port":0}`,
		`not json at all`,
		`{"id":5,"type":"ready"}`,
	}, "\n") + "\n")
	if err := serve(in, &out, &errBuf, c); err != nil {
		t.Fatalf("serve: %v", err)
	}
	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 4 {
		t.Fatalf("want 4 replies (unknown type skipped), got %d: %s", len(lines), out.String())
	}
	var first map[string]any
	_ = json.Unmarshal([]byte(lines[0]), &first)
	if first["type"] != "reply" || first["id"] != "7" || first["ok"] != true {
		t.Errorf("first reply = %v", first)
	}
	var second map[string]any
	_ = json.Unmarshal([]byte(lines[1]), &second)
	if second["id"] != "n2" {
		t.Errorf("string id lost: %v", second)
	}
	var failed map[string]any
	_ = json.Unmarshal([]byte(lines[2]), &failed)
	if failed["id"] != "4" || failed["ok"] != false || failed["error"] == nil {
		t.Errorf("error reply = %v", failed)
	}
	if !strings.Contains(errBuf.String(), "not JSON") {
		t.Errorf("stderr = %q", errBuf.String())
	}
}

func TestRegistryParseHelpers(t *testing.T) {
	if !isLoopbackHost("localhost") || !isLoopbackHost("127.0.0.1") || !isLoopbackHost("::1") || isLoopbackHost("10.0.0.5") {
		t.Error("loopback classification")
	}
}

type failingExport struct {
	*os.File
	failClose bool
}

func (f failingExport) Write(p []byte) (int, error) {
	if f.failClose {
		return f.File.Write(p)
	}
	n, _ := f.File.Write(p[:1])
	return n, io.ErrShortWrite
}

func (f failingExport) Close() error {
	err := f.File.Close()
	if f.failClose {
		return errors.New("close failed")
	}
	return err
}

func TestFailedExportCleanup(t *testing.T) {
	path := filepath.Join(t.TempDir(), "report.md")
	for _, closeFailure := range []bool{false, true} {
		f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if err != nil {
			t.Fatal(err)
		}
		if err := writeNewExport(path, failingExport{f, closeFailure}, []byte("report")); err == nil {
			t.Fatal("export failure not reported")
		}
		if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("failed file remains: %v", err)
		}
	}
}

func TestExclusiveExports(t *testing.T) {
	dir := t.TempDir()
	c := newCompanion(realMachine)
	for _, name := range []string{"models.md", "models-2.md", "models-3.md"} {
		answer, failure := c.handle(request{Type: "writeFile", Dir: dir, Name: "models.md", Text: name})
		if failure != nil || answer.(map[string]any)["path"] != filepath.Join(dir, name) {
			t.Fatalf("%v %v", answer, failure)
		}
	}
	for _, name := range []string{"models.md", "models-2.md", "models-3.md"} {
		data, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil || string(data) != name {
			t.Fatalf("%q: %q %v", name, data, err)
		}
	}
	if _, failure := c.handle(request{Type: "writeFile", Dir: dir, Name: "big.md", Text: strings.Repeat("字", 66667)}); failure == nil || failure.Code != "INPUT_TOO_LARGE" {
		t.Fatal("UTF-8 limit not enforced")
	}
}
