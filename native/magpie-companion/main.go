// magpie-companion — the Magpie plugin's own small program (Kettu Tier 3 native companion).
//
// It speaks one JSON value per line on stdin/stdout with the plugin script:
//
//	script -> program  {"id": 7, "type": "lan"}                 request, answered with the same id
//	program -> script  {"type": "hello", "program": "magpie-companion", "version": "0.22.1", ...}
//	                   {"type": "reply", "id": 7, "ok": true, "data": {...}}
//	                   {"type": "reply", "id": 7, "ok": false, "error": {"code": "INPUT_INVALID", "message": "..."}}
//
// A line it does not know is ignored, so the script can learn new types first.  Each reply is
// written and flushed at once; notes go to stderr, which Kettu puts in the plugin log.  The
// program holds no account key, reads or writes no file by itself, and does nothing on a timer:
// it only answers requests the plugin script sends after an explicit user action or view read.
// It leaves as soon as its input ends (the plugin was stopped, updated, or Kettu quit).
//
// What it can do that the QuickJS sandbox cannot:
//
//	lan             this computer's host name and interface list with private IPv4 addresses
//	                (the LAN address a phone or another computer needs), loopback address
//	probe           whether a TCP port answers (a loopback or LAN health check)
//	gatewayProbe    whether a Magpie gateway answers at an http origin (GET /v1/models, no key)
//	proxy           the HTTP(S) proxy settings of this computer (environment + Windows registry)
//	portIsFree      whether a local port can be bound right now (choose another gateway port)
//	writeFile       save an export the user asked for into a folder they chose (or Downloads),
//	                bounded in size and never a binary
//	readFile        read a bounded UTF-8 text file the user named in the plugin settings
//	copy            put text on the system clipboard after the user clicked Copy
//
// Go standard library only; CGO_ENABLED=0 builds one static small exe.
package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	programName    = "magpie-companion"
	programVersion = "0.22.1"
	// Kettu leaves out a line of more than 1 MB; accept up to the limit it passes on, and keep
	// texts we write or return small enough that their JSON reply stays well under it.
	maxLineBytes      = 1024 * 1024
	maxWrittenBytes   = 200000
	maxClipboardBytes = 300 * 1024
	maxReadBytes      = 200 * 1024
	maxProbeBody      = 8192
)

type hello struct {
	Type    string `json:"type"`
	Program string `json:"program"`
	Version string `json:"version"`
	OS      string `json:"os"`
	Arch    string `json:"arch"`
	PID     int    `json:"pid"`
}

// request is one line the script sends: a type and the fields that type needs.  A type this
// version does not know is passed over with no reply.
type request struct {
	ID       json.RawMessage `json:"id"`
	Type     string          `json:"type"`
	Host     string          `json:"host"`
	Port     int             `json:"port"`
	Origin   string          `json:"origin"`
	Dir      string          `json:"dir"`
	Name     string          `json:"name"`
	Path     string          `json:"path"`
	Text     string          `json:"text"`
	Internet bool            `json:"internet"`
}

type reply struct {
	Type  string `json:"type"`
	ID    string `json:"id"`
	OK    bool   `json:"ok"`
	Data  any    `json:"data,omitempty"`
	Error *rerr  `json:"error,omitempty"`
}

type rerr struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// --- machine seams (replaced in tests) -------------------------------------

type interfaceAddr struct {
	Name      string `json:"name"`
	IPv4      string `json:"ipv4"`
	Private   bool   `json:"private"`
	Loopback  bool   `json:"loopback,omitempty"`
	LinkLocal bool   `json:"linkLocal,omitempty"`
}

type machine struct {
	hostname      func() (string, error)
	interfaces    func() ([]interfaceAddr, error)
	listenTCP     func(address string) (io.Closer, error)
	dialTCP       func(address string, timeout time.Duration) (net.Conn, error)
	getenv        func(string) string
	registryProxy func() (enabled bool, server, override, autoConfig string, err error)
	writeFile     func(path string, data []byte) error
	readFile      func(path string) ([]byte, error)
	stat          func(path string) (exists bool, isDir bool, err error)
	defaultDir    func() string
	copyText      func(text string) error
	goos          string
}

var realMachine = machine{
	hostname: os.Hostname,
	interfaces: func() ([]interfaceAddr, error) {
		raw, err := net.Interfaces()
		if err != nil {
			return nil, err
		}
		out := []interfaceAddr{}
		for _, iface := range raw {
			addrs, aerr := iface.Addrs()
			if aerr != nil {
				continue
			}
			for _, a := range addrs {
				ipnet, ok := a.(*net.IPNet)
				if !ok || ipnet.IP == nil {
					continue
				}
				v4 := ipnet.IP.To4()
				if v4 == nil {
					continue
				}
				out = append(out, interfaceAddr{
					Name: iface.Name, IPv4: v4.String(), Private: isPrivateV4(v4),
					Loopback: v4.IsLoopback(), LinkLocal: v4.IsLinkLocalUnicast(),
				})
			}
		}
		return out, nil
	},
	listenTCP: func(address string) (io.Closer, error) { return net.Listen("tcp", address) },
	dialTCP: func(address string, timeout time.Duration) (net.Conn, error) {
		return net.DialTimeout("tcp", address, timeout)
	},
	getenv:        os.Getenv,
	registryProxy: windowsRegistryProxy,
	writeFile: func(path string, data []byte) error {
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			return err
		}
		f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0o600)
		if err != nil {
			return err
		}
		return writeNewExport(path, f, data)
	},
	readFile: func(path string) ([]byte, error) {
		f, err := os.Open(path)
		if err != nil {
			return nil, err
		}
		defer f.Close()
		// One byte over the limit so an oversized file is reported, never silently cut.
		return io.ReadAll(io.LimitReader(f, maxReadBytes+1))
	},
	stat: func(path string) (bool, bool, error) {
		info, err := os.Stat(path)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return false, false, nil
			}
			return false, false, err
		}
		return true, info.IsDir(), nil
	},
	defaultDir: defaultExportDir,
	copyText:   setClipboardText,
	goos:       runtime.GOOS,
}

func isPrivateV4(ip net.IP) bool {
	v4 := ip.To4()
	if v4 == nil {
		return false
	}
	if v4.IsLoopback() || v4.IsLinkLocalUnicast() {
		return false
	}
	if v4[0] == 10 {
		return true
	}
	if v4[0] == 172 && v4[1] >= 16 && v4[1] <= 31 {
		return true
	}
	if v4[0] == 192 && v4[1] == 168 {
		return true
	}
	// CGNAT 100.64.0.0/10 (Tailscale and carrier networks).
	return v4[0] == 100 && v4[1] >= 64 && v4[1] <= 127
}

// defaultExportDir is where exports go when the user did not choose a folder: Downloads when
// it exists, else the home folder.
func defaultExportDir() string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return ""
	}
	downloads := filepath.Join(home, "Downloads")
	if info, serr := os.Stat(downloads); serr == nil && info.IsDir() {
		return downloads
	}
	return home
}

// --- handlers -------------------------------------------------------------

type companion struct {
	m machine
}

func newCompanion(m machine) *companion { return &companion{m: m} }

// handle answers one parsed request.  nil, nil means the type is not known here.
func (c *companion) handle(req request) (any, *rerr) {
	switch req.Type {
	case "ready":
		return map[string]any{"ready": true, "program": programName, "version": programVersion}, nil
	case "lan":
		return c.lan(req)
	case "probe":
		return c.probe(req)
	case "gatewayProbe":
		return c.gatewayProbe(req)
	case "proxy":
		return c.proxy()
	case "portIsFree":
		return c.portIsFree(req)
	case "writeFile":
		return c.writeFile(req)
	case "readFile":
		return c.readFile(req)
	case "copy":
		return c.copy(req)
	default:
		return nil, nil
	}
}

type lanResult struct {
	Hostname   string          `json:"hostname"`
	IPv4       string          `json:"ipv4"`
	Addresses  []string        `json:"addresses"`
	Interfaces []interfaceAddr `json:"interfaces"`
	Loopback   string          `json:"loopback"`
	Internet   *bool           `json:"internet,omitempty"`
}

func (c *companion) lan(req request) (any, *rerr) {
	name, herr := c.m.hostname()
	if herr != nil {
		name = ""
	}
	list, ierr := c.m.interfaces()
	if ierr != nil || list == nil {
		list = []interfaceAddr{}
	}
	// Private LAN addresses first so the first usable one is the primary.
	sort.SliceStable(list, func(i, j int) bool {
		rank := func(a interfaceAddr) int {
			switch {
			case a.Loopback:
				return 2
			case a.Private:
				return 0
			default:
				return 1
			}
		}
		return rank(list[i]) < rank(list[j])
	})
	addresses := []string{}
	loopback := ""
	primary := ""
	for _, item := range list {
		if item.Loopback {
			if loopback == "" {
				loopback = item.IPv4
			}
			continue
		}
		if item.LinkLocal || strings.HasPrefix(item.IPv4, "169.254.") {
			continue
		}
		seen := false
		for _, have := range addresses {
			if have == item.IPv4 {
				seen = true
				break
			}
		}
		if !seen {
			addresses = append(addresses, item.IPv4)
		}
		if primary == "" && item.Private {
			primary = item.IPv4
		}
	}
	if primary == "" && len(addresses) > 0 {
		primary = addresses[0]
	}
	result := lanResult{Hostname: name, IPv4: primary, Addresses: addresses, Interfaces: list, Loopback: loopback}
	if req.Internet {
		ok := false
		if conn, derr := c.m.dialTCP("1.1.1.1:443", 700*time.Millisecond); derr == nil {
			ok = true
			_ = conn.Close()
		}
		result.Internet = &ok
	}
	return result, nil
}

var hostPattern = regexp.MustCompile(`^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$`)

type probeResult struct {
	Host      string `json:"host"`
	Port      int    `json:"port"`
	Open      bool   `json:"open"`
	LatencyMs int64  `json:"latencyMs"`
	Reason    string `json:"reason,omitempty"`
}

func (c *companion) probe(req request) (any, *rerr) {
	host := req.Host
	if host == "" {
		host = "127.0.0.1"
	}
	if !isLoopbackHost(host) && net.ParseIP(host) == nil && !hostPattern.MatchString(host) {
		return nil, &rerr{Code: "INPUT_INVALID", Message: "host must be an IP address or host name"}
	}
	if req.Port < 1 || req.Port > 65535 {
		return nil, &rerr{Code: "INPUT_INVALID", Message: "port must be 1-65535"}
	}
	started := time.Now()
	conn, derr := c.m.dialTCP(net.JoinHostPort(host, strconv.Itoa(req.Port)), 900*time.Millisecond)
	latency := time.Since(started).Milliseconds()
	if derr != nil {
		reason := "refused"
		var ne net.Error
		if errors.As(derr, &ne) && ne.Timeout() {
			reason = "timeout"
		}
		return probeResult{Host: host, Port: req.Port, Open: false, LatencyMs: latency, Reason: reason}, nil
	}
	if conn != nil {
		_ = conn.Close()
	}
	return probeResult{Host: host, Port: req.Port, Open: true, LatencyMs: latency}, nil
}

type gatewayResult struct {
	Reachable bool   `json:"reachable"`
	Status    int    `json:"status"`
	Magpie    bool   `json:"magpie"`
	LatencyMs int64  `json:"latencyMs"`
	Reason    string `json:"reason,omitempty"`
}

// parseHttpOrigin accepts only an exact http origin (scheme, host, optional port, no path).
func parseHttpOrigin(raw string) (scheme, hostPort, host string, port int, ok bool) {
	value := strings.TrimSuffix(strings.TrimSpace(raw), "/")
	lower := strings.ToLower(value)
	switch {
	case strings.HasPrefix(lower, "http://"):
		scheme = "http"
		value = value[len("http://"):]
	case strings.HasPrefix(lower, "https://"):
		scheme = "https"
		value = value[len("https://"):]
	default:
		return "", "", "", 0, false
	}
	if value == "" || strings.ContainsAny(value, "/?#@ \t\r\n") {
		return "", "", "", 0, false
	}
	// Supply the scheme default before splitting so IPv6 brackets are handled identically.
	bracketed := strings.HasPrefix(value, "[")
	if !strings.Contains(value, ":") || (bracketed && strings.HasSuffix(value, "]")) {
		if scheme == "https" {
			value += ":443"
		} else {
			value += ":80"
		}
	}
	host, rawPort, err := net.SplitHostPort(value)
	if err != nil || host == "" || (bracketed && (!strings.Contains(host, ":") || net.ParseIP(host) == nil)) {
		return "", "", "", 0, false
	}
	port, err = strconv.Atoi(rawPort)
	if err != nil || port < 1 || port > 65535 || strings.HasPrefix(rawPort, "+") {
		return "", "", "", 0, false
	}
	if !bracketed && !hostPattern.MatchString(host) {
		return "", "", "", 0, false
	}
	return scheme, net.JoinHostPort(host, strconv.Itoa(port)), host, port, true
}

// A model list or generic key challenge proves HTTP reachability, not gateway identity.
func (c *companion) gatewayProbe(req request) (any, *rerr) {
	scheme, hostPort, _, _, ok := parseHttpOrigin(req.Origin)
	if !ok {
		return nil, &rerr{Code: "INPUT_INVALID", Message: "origin must be an exact http(s) origin"}
	}
	started := time.Now()
	if scheme != "http" {
		// TLS is left to the plugin's own http reads; only a TCP check is offered here.
		conn, derr := c.m.dialTCP(hostPort, 900*time.Millisecond)
		latency := time.Since(started).Milliseconds()
		if derr != nil {
			reason := "refused"
			var ne net.Error
			if errors.As(derr, &ne) && ne.Timeout() {
				reason = "timeout"
			}
			return gatewayResult{Reachable: false, LatencyMs: latency, Reason: reason}, nil
		}
		_ = conn.Close()
		return gatewayResult{Reachable: true, LatencyMs: latency, Reason: "https-tcp-only"}, nil
	}
	conn, derr := c.m.dialTCP(hostPort, 900*time.Millisecond)
	latency := time.Since(started).Milliseconds()
	if derr != nil {
		reason := "refused"
		var ne net.Error
		if errors.As(derr, &ne) && ne.Timeout() {
			reason = "timeout"
		}
		return gatewayResult{Reachable: false, LatencyMs: latency, Reason: reason}, nil
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(1500 * time.Millisecond))
	requestText := fmt.Sprintf("GET /v1/models HTTP/1.1\r\nHost: %s\r\nAccept: application/json\r\nAccept-Encoding: identity\r\nUser-Agent: %s/%s\r\nConnection: close\r\n\r\n", hostPort, programName, programVersion)
	if _, werr := io.WriteString(conn, requestText); werr != nil {
		return gatewayResult{Reachable: true, LatencyMs: time.Since(started).Milliseconds(), Reason: "write-failed"}, nil
	}
	raw, _ := io.ReadAll(io.LimitReader(conn, maxProbeBody))
	text := string(raw)
	status := 0
	if line, _, found := strings.Cut(text, "\n"); found || line != "" {
		fields := strings.Fields(strings.TrimSpace(line))
		if len(fields) >= 2 && strings.HasPrefix(fields[0], "HTTP/") {
			status, _ = strconv.Atoi(fields[1])
		}
	}
	latency = time.Since(started).Milliseconds()
	if status == 0 {
		return gatewayResult{Reachable: true, LatencyMs: latency, Reason: "no-http-answer"}, nil
	}
	_, body, _ := strings.Cut(text, "\r\n\r\n")
	magpie := (status == 401 || status == 403) && strings.Contains(strings.ToLower(body), "magpie gateway")
	return gatewayResult{Reachable: true, Status: status, Magpie: magpie, LatencyMs: latency}, nil
}

type proxyResult struct {
	Environment map[string]string `json:"environment"`
	HTTPProxy   string            `json:"httpProxy"`
	HTTPSProxy  string            `json:"httpsProxy"`
	NoProxy     string            `json:"noProxy"`
	System      systemProxy       `json:"system"`
}

type systemProxy struct {
	Enabled    bool   `json:"enabled"`
	Server     string `json:"server"`
	Override   string `json:"override"`
	AutoConfig string `json:"autoConfig"`
}

func (c *companion) proxy() (any, *rerr) {
	out := map[string]string{}
	for _, key := range []string{"HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"} {
		value := strings.TrimSpace(c.m.getenv(key))
		if value == "" {
			value = strings.TrimSpace(c.m.getenv(strings.ToLower(key)))
		}
		if value != "" {
			out[key] = value
		}
	}
	enable, server, override, auto, _ := c.m.registryProxy()
	return proxyResult{
		Environment: out,
		HTTPProxy:   firstOf(out, "HTTP_PROXY", "ALL_PROXY"),
		HTTPSProxy:  firstOf(out, "HTTPS_PROXY", "ALL_PROXY"),
		NoProxy:     out["NO_PROXY"],
		System:      systemProxy{Enabled: enable, Server: server, Override: override, AutoConfig: auto},
	}, nil
}

func firstOf(values map[string]string, keys ...string) string {
	for _, key := range keys {
		if v := values[key]; v != "" {
			return v
		}
	}
	return ""
}

type portResult struct {
	Port int  `json:"port"`
	Free bool `json:"free"`
}

func (c *companion) portIsFree(req request) (any, *rerr) {
	if req.Port < 1 || req.Port > 65535 {
		return nil, &rerr{Code: "INPUT_INVALID", Message: "port must be 1-65535"}
	}
	closer, lerr := c.m.listenTCP(net.JoinHostPort("127.0.0.1", strconv.Itoa(req.Port)))
	if lerr != nil {
		return portResult{Port: req.Port, Free: false}, nil
	}
	if closer != nil {
		_ = closer.Close()
	}
	return portResult{Port: req.Port, Free: true}, nil
}

// safeName is one plain file name inside a folder the user chose: no separators, no "..", no
// control characters, bounded length.
func safeName(name string) bool {
	if name == "" || len(name) > 120 || name == "." || name == ".." || strings.ContainsAny(name, "/\\:*?\"<>|\x00") {
		return false
	}
	if strings.HasSuffix(name, ".") || strings.HasSuffix(name, " ") {
		return false
	}
	for _, r := range name {
		if r < 0x20 || r == 0x7f {
			return false
		}
	}
	return true
}

// writeFile saves text the user asked to export.  Dir is an absolute folder (or "" for the
// default export folder) and Name one plain file name below it; Path is the exact file path
// when the user picked a file.  A folder is never written as a file and no name leaves Dir.
func (c *companion) writeFile(req request) (any, *rerr) {
	if !utf8.ValidString(req.Text) {
		return nil, &rerr{Code: "INPUT_INVALID", Message: "text must be UTF-8"}
	}
	if len(req.Text) > maxWrittenBytes {
		return nil, &rerr{Code: "INPUT_TOO_LARGE", Message: fmt.Sprintf("text is limited to %d bytes", maxWrittenBytes)}
	}
	if strings.ContainsRune(req.Text, 0) {
		return nil, &rerr{Code: "INPUT_INVALID", Message: "text must not hold a NUL byte"}
	}
	var target string
	if req.Path != "" {
		if !filepath.IsAbs(req.Path) {
			return nil, &rerr{Code: "INPUT_INVALID", Message: "path must be absolute"}
		}
		target = filepath.Clean(req.Path)
		if base := filepath.Base(target); base == "." || base == string(filepath.Separator) || !safeName(base) {
			return nil, &rerr{Code: "INPUT_INVALID", Message: "path must name a plain file"}
		}
		if exists, isDir, serr := c.m.stat(target); serr == nil && exists && isDir {
			return nil, &rerr{Code: "INPUT_INVALID", Message: "path is a folder; give a file name"}
		}
	} else {
		if !safeName(req.Name) {
			return nil, &rerr{Code: "INPUT_INVALID", Message: "name must be one plain file name"}
		}
		dir := req.Dir
		if dir == "" {
			dir = c.m.defaultDir()
			if dir == "" {
				return nil, &rerr{Code: "NO_DEFAULT_DIR", Message: "no folder to export into"}
			}
		}
		if !filepath.IsAbs(dir) {
			return nil, &rerr{Code: "INPUT_INVALID", Message: "dir must be an absolute folder"}
		}
		cleaned := filepath.Clean(dir)
		exists, isDir, serr := c.m.stat(cleaned)
		if serr != nil || !exists || !isDir {
			return nil, &rerr{Code: "NOT_FOUND", Message: "dir is not a folder"}
		}
		target = filepath.Join(cleaned, req.Name)
	}
	// Only the exclusive open decides the winner, including across companion processes.
	ext := filepath.Ext(target)
	base := strings.TrimSuffix(target, ext)
	data := []byte(req.Text)
	for n := 1; n <= 1000; n++ {
		if n > 1 {
			target = fmt.Sprintf("%s-%d%s", base, n, ext)
		}
		err := c.m.writeFile(target, data)
		if errors.Is(err, os.ErrExist) {
			continue
		}
		if err != nil {
			return nil, &rerr{Code: "WRITE_FAILED", Message: "could not write the file"}
		}
		return map[string]any{"path": target, "bytes": len(data), "append": false}, nil
	}
	return nil, &rerr{Code: "WRITE_FAILED", Message: "no unused export name"}
}

// Called only after an exclusive create; existing files never enter this cleanup path.
func writeNewExport(path string, f io.WriteCloser, data []byte) error {
	n, err := f.Write(data)
	if err == nil && n != len(data) {
		err = io.ErrShortWrite
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return errors.Join(err, os.Remove(path))
	}
	return nil
}

// readFile reads a bounded UTF-8 text file the user named in the plugin settings.
func (c *companion) readFile(req request) (any, *rerr) {
	if req.Path == "" || !filepath.IsAbs(req.Path) {
		return nil, &rerr{Code: "INPUT_INVALID", Message: "path must be absolute"}
	}
	target := filepath.Clean(req.Path)
	exists, isDir, serr := c.m.stat(target)
	if serr != nil || !exists {
		return nil, &rerr{Code: "NOT_FOUND", Message: "file not found"}
	}
	if isDir {
		return nil, &rerr{Code: "INPUT_INVALID", Message: "path is a folder"}
	}
	raw, failure := c.m.readFile(target)
	if failure != nil {
		return nil, &rerr{Code: "READ_FAILED", Message: "could not read the file"}
	}
	if len(raw) > maxReadBytes {
		return nil, &rerr{Code: "INPUT_TOO_LARGE", Message: fmt.Sprintf("file is limited to %d bytes", maxReadBytes)}
	}
	if !utf8.Valid(raw) {
		return nil, &rerr{Code: "INPUT_INVALID", Message: "file is not UTF-8 text"}
	}
	return map[string]any{"path": target, "text": string(raw), "bytes": len(raw)}, nil
}

func (c *companion) copy(req request) (any, *rerr) {
	if req.Text == "" || len(req.Text) > maxClipboardBytes {
		return nil, &rerr{Code: "INPUT_INVALID", Message: fmt.Sprintf("text must be 1..%d bytes", maxClipboardBytes)}
	}
	if cerr := c.m.copyText(req.Text); cerr != nil {
		return nil, &rerr{Code: "COPY_FAILED", Message: "could not write the clipboard"}
	}
	return map[string]any{"copied": true, "bytes": len(req.Text)}, nil
}

func isLoopbackHost(host string) bool {
	lower := strings.ToLower(host)
	if lower == "localhost" || strings.HasSuffix(lower, ".localhost") {
		return true
	}
	if ip := net.ParseIP(host); ip != nil {
		return ip.IsLoopback()
	}
	return false
}

// --- wire loop ------------------------------------------------------------

// normalizeID keeps the id exactly as the script sent it (a number or a string) so the reply
// carries the same JSON value.
func normalizeID(raw json.RawMessage) string {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return ""
	}
	if strings.HasPrefix(trimmed, `"`) {
		var s string
		if json.Unmarshal(raw, &s) == nil {
			return s
		}
	}
	return trimmed
}

func writeLine(w io.Writer, value any) error {
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	data = append(data, '\n')
	_, err = w.Write(data)
	return err
}

// serve reads request lines until input ends.  A line of a type this version does not know gets
// no reply; a line that is not JSON is noted on stderr only (never on stdout).
func serve(r io.Reader, w io.Writer, stderr io.Writer, comp *companion) error {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 0, 64*1024), maxLineBytes)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var req request
		if uerr := json.Unmarshal([]byte(line), &req); uerr != nil {
			fmt.Fprintf(stderr, "ignored a line that is not JSON (%d bytes)\n", len(line))
			continue
		}
		if req.Type == "" {
			continue
		}
		data, failure := comp.handle(req)
		id := normalizeID(req.ID)
		if data == nil && failure == nil {
			continue
		}
		if id == "" {
			// A request without an id is a notification; the program has nothing to announce.
			continue
		}
		if failure != nil {
			if werr := writeLine(w, reply{Type: "reply", ID: id, OK: false, Error: failure}); werr != nil {
				return werr
			}
			continue
		}
		if werr := writeLine(w, reply{Type: "reply", ID: id, OK: true, Data: data}); werr != nil {
			return werr
		}
	}
	return scanner.Err()
}

func main() {
	// Notes go to stderr, which Kettu puts in the plugin's log; stdout carries only JSON lines.
	fmt.Fprintf(os.Stderr, "%s %s starting (%s/%s)\n", programName, programVersion, runtime.GOOS, runtime.GOARCH)
	if err := writeLine(os.Stdout, hello{Type: "hello", Program: programName, Version: programVersion, OS: runtime.GOOS, Arch: runtime.GOARCH, PID: os.Getpid()}); err != nil {
		fmt.Fprintf(os.Stderr, "could not write hello: %v\n", err)
		os.Exit(1)
	}
	if err := serve(os.Stdin, os.Stdout, os.Stderr, newCompanion(realMachine)); err != nil {
		fmt.Fprintf(os.Stderr, "input read failed: %v\n", err)
		os.Exit(1)
	}
	// Input ended: the plugin stopped or Kettu is quitting.  Leave at once; nothing is left behind.
	os.Exit(0)
}
