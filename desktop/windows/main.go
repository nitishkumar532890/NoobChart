//go:build windows

package main

import (
	"bytes"
	"crypto/rand"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"github.com/jchv/go-webview2"
)

const (
	appVersion = "v.1.1.1.17"
	engineHost     = "127.0.0.1"
	enginePort     = 45110
	maxMemEntries  = 128
	maxDiskFiles   = 240
	diskTTL        = 24 * time.Hour
	handoffTTL     = 5 * time.Minute
	defaultChart   = "https://www.noobchart.com/chart"
	webview2URL    = "https://go.microsoft.com/fwlink/p/?LinkId=2124703"
)

type cacheEntry struct {
	Key  string            `json:"key,omitempty"`
	At   int64             `json:"at"`
	Bars []json.RawMessage `json:"bars"`
}

type authHandoff struct {
	AccessToken  string
	RefreshToken string
	At           time.Time
}

type engineStats struct {
	Hits     int64 `json:"hits"`
	DiskHits int64 `json:"diskHits"`
	Misses   int64 `json:"misses"`
	Writes   int64 `json:"writes"`
}

type localEngine struct {
	mu       sync.Mutex
	mem      map[string]cacheEntry
	memOrder []string
	handoffs map[string]authHandoff
	stats    engineStats
	cacheDir string
	srv      *http.Server
}

func newLocalEngine() *localEngine {
	base := os.Getenv("LOCALAPPDATA")
	if base == "" {
		base = os.TempDir()
	}
	dir := filepath.Join(base, "NoobChart", "bars")
	_ = os.MkdirAll(dir, 0o755)
	return &localEngine{
		mem:      make(map[string]cacheEntry),
		handoffs: make(map[string]authHandoff),
		cacheDir: dir,
	}
}

func keyHash(key string) string {
	sum := sha1.Sum([]byte(key))
	return hex.EncodeToString(sum[:])
}

func (e *localEngine) setMem(key string, entry cacheEntry) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if _, exists := e.mem[key]; !exists {
		e.memOrder = append(e.memOrder, key)
	}
	e.mem[key] = entry
	for len(e.memOrder) > maxMemEntries {
		oldest := e.memOrder[0]
		e.memOrder = e.memOrder[1:]
		delete(e.mem, oldest)
	}
}

func (e *localEngine) getBars(key string, limit int) (cacheEntry, bool) {
	nowMs := time.Now().UnixMilli()
	ttlMs := diskTTL.Milliseconds()

	e.mu.Lock()
	entry, ok := e.mem[key]
	if ok && nowMs-entry.At < ttlMs {
		e.stats.Hits++
		e.mu.Unlock()
		return sliceEntry(entry, limit), true
	}
	e.mu.Unlock()

	p := filepath.Join(e.cacheDir, keyHash(key)+".json")
	if raw, err := os.ReadFile(p); err == nil {
		var parsed cacheEntry
		if json.Unmarshal(raw, &parsed) == nil && len(parsed.Bars) > 0 && nowMs-parsed.At < ttlMs {
			e.setMem(key, parsed)
			e.mu.Lock()
			e.stats.DiskHits++
			e.mu.Unlock()
			return sliceEntry(parsed, limit), true
		}
	}

	e.mu.Lock()
	e.stats.Misses++
	e.mu.Unlock()
	return cacheEntry{}, false
}

func sliceEntry(entry cacheEntry, limit int) cacheEntry {
	if limit > 0 && len(entry.Bars) > limit {
		copied := *(&entry)
		copied.Bars = entry.Bars[len(entry.Bars)-limit:]
		return copied
	}
	return entry
}

func (e *localEngine) putBars(key string, bars []json.RawMessage) {
	if key == "" || len(bars) == 0 {
		return
	}
	entry := cacheEntry{At: time.Now().UnixMilli(), Bars: bars}
	e.setMem(key, entry)
	e.mu.Lock()
	e.stats.Writes++
	e.mu.Unlock()

	go func(k string, en cacheEntry) {
		en.Key = k
		if data, err := json.Marshal(en); err == nil {
			_ = os.WriteFile(filepath.Join(e.cacheDir, keyHash(k)+".json"), data, 0o644)
		}
	}(key, entry)
}

func (e *localEngine) startCleanupLoop() {
	t := time.NewTicker(5 * time.Minute)
	go func() {
		for range t.C {
			nowMs := time.Now().UnixMilli()
			ttlMs := diskTTL.Milliseconds()
			e.mu.Lock()
			for k, v := range e.mem {
				if nowMs-v.At >= ttlMs {
					delete(e.mem, k)
				}
			}
			e.mu.Unlock()

			entries, err := os.ReadDir(e.cacheDir)
			if err != nil || len(entries) <= maxDiskFiles {
				continue
			}
			type fInfo struct {
				path string
				mod  time.Time
			}
			var files []fInfo
			for _, de := range entries {
				if de.IsDir() || !strings.HasSuffix(de.Name(), ".json") {
					continue
				}
				if info, err := de.Info(); err == nil {
					files = append(files, fInfo{filepath.Join(e.cacheDir, de.Name()), info.ModTime()})
				}
			}
			sort.Slice(files, func(i, j int) bool { return files[i].mod.Before(files[j].mod) })
			rem := len(files)
			cutoff := time.Now().Add(-2 * diskTTL)
			for _, f := range files {
				if rem > maxDiskFiles || f.mod.Before(cutoff) {
					_ = os.Remove(f.path)
					rem--
				}
			}
		}
	}()
}

func isAllowedOrigin(origin string) string {
	if origin == "" {
		return ""
	}
	u, err := url.Parse(origin)
	if err != nil {
		return ""
	}
	h := strings.ToLower(u.Hostname())
	if strings.EqualFold(u.Scheme, "https") && (h == "www.noobchart.com" || h == "noobchart.com") {
		return u.Scheme + "://" + u.Host
	}
	if strings.EqualFold(u.Scheme, "http") && (h == "127.0.0.1" || h == "localhost") {
		return u.Scheme + "://" + u.Host
	}
	return ""
}

func isValidBarKey(key string) bool {
	if len(key) == 0 || len(key) > 120 || strings.Contains(key, "..") {
		return false
	}
	for i := 0; i < len(key); i++ {
		c := key[i]
		if !((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == ':' || c == '.' || c == '_' || c == '/' || c == '-') {
			return false
		}
	}
	return true
}

func writeJSON(w http.ResponseWriter, r *http.Request, status int, payload any) {
	safeOrigin := isAllowedOrigin(r.Header.Get("Origin"))
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if safeOrigin != "" {
		w.Header().Set("Access-Control-Allow-Origin", safeOrigin)
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
		w.Header().Set("Vary", "Origin")
	}
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func (e *localEngine) start() {
	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		secSite := strings.ToLower(r.Header.Get("Sec-Fetch-Site"))
		if secSite == "cross-site" {
			writeJSON(w, r, http.StatusForbidden, map[string]any{"ok": false, "error": "Untrusted request rejected"})
			return
		}
		origin := r.Header.Get("Origin")
		if origin != "" && isAllowedOrigin(origin) == "" {
			writeJSON(w, r, http.StatusForbidden, map[string]any{"ok": false, "error": "Untrusted origin rejected"})
			return
		}
		if r.Method == http.MethodOptions {
			writeJSON(w, r, http.StatusNoContent, map[string]any{})
			return
		}
		switch r.URL.Path {
		case "/health":
			e.mu.Lock()
			st := e.stats
			memCount := len(e.mem)
			e.mu.Unlock()
			writeJSON(w, r, http.StatusOK, map[string]any{
				"ok":         true,
				"version":    appVersion,
				"arch":       runtime.GOARCH,
				"platform":   "windows",
				"cpus":       runtime.NumCPU(),
				"memEntries": memCount,
				"stats":      st,
			})
		case "/bars":
			if r.Method == http.MethodGet {
				key := r.URL.Query().Get("key")
				if !isValidBarKey(key) {
					writeJSON(w, r, http.StatusBadRequest, map[string]any{"ok": false, "error": "Invalid key"})
					return
				}
				limit := 0
				fmt.Sscanf(r.URL.Query().Get("limit"), "%d", &limit)
				if limit < 0 {
					limit = 0
				} else if limit > 10000 {
					limit = 10000
				}
				if entry, ok := e.getBars(key, limit); ok {
					writeJSON(w, r, http.StatusOK, map[string]any{"ok": true, "at": entry.At, "bars": entry.Bars})
				} else {
					writeJSON(w, r, http.StatusOK, map[string]any{"ok": false})
				}
				return
			}
			if r.Method == http.MethodPost {
				var body struct {
					Key  string            `json:"key"`
					Bars []json.RawMessage `json:"bars"`
				}
				if err := json.NewDecoder(io.LimitReader(r.Body, 4*1024*1024)).Decode(&body); err != nil || !isValidBarKey(body.Key) || len(body.Bars) == 0 || len(body.Bars) > 10000 {
					writeJSON(w, r, http.StatusBadRequest, map[string]any{"ok": false, "error": "Invalid payload"})
					return
				}
				e.putBars(body.Key, body.Bars)
				writeJSON(w, r, http.StatusOK, map[string]any{"ok": true, "count": len(body.Bars)})
				return
			}
		case "/auth-handoff":
			if r.Method == http.MethodPost {
				var body struct {
					Nonce        string `json:"nonce"`
					AccessToken  string `json:"access_token"`
					RefreshToken string `json:"refresh_token"`
				}
				if err := json.NewDecoder(io.LimitReader(r.Body, 256*1024)).Decode(&body); err != nil ||
					len(body.Nonce) < 8 || len(body.Nonce) > 128 || body.AccessToken == "" || body.RefreshToken == "" {
					writeJSON(w, r, http.StatusBadRequest, map[string]any{"ok": false, "error": "Invalid auth handoff payload"})
					return
				}
				now := time.Now()
				e.mu.Lock()
				for k, v := range e.handoffs {
					if now.Sub(v.At) > handoffTTL {
						delete(e.handoffs, k)
					}
				}
				e.handoffs[body.Nonce] = authHandoff{AccessToken: body.AccessToken, RefreshToken: body.RefreshToken, At: now}
				e.mu.Unlock()
				writeJSON(w, r, http.StatusOK, map[string]any{"ok": true})
				return
			}
			if r.Method == http.MethodGet {
				nonce := strings.TrimSpace(r.URL.Query().Get("nonce"))
				e.mu.Lock()
				entry, ok := e.handoffs[nonce]
				if !ok || time.Since(entry.At) > handoffTTL {
					if nonce != "" {
						delete(e.handoffs, nonce)
					}
					e.mu.Unlock()
					writeJSON(w, r, http.StatusOK, map[string]any{"ok": false})
					return
				}
				delete(e.handoffs, nonce)
				e.mu.Unlock()
				writeJSON(w, r, http.StatusOK, map[string]any{
					"ok":            true,
					"access_token":  entry.AccessToken,
					"refresh_token": entry.RefreshToken,
				})
				return
			}
		case "/shutdown":
			if r.Method == http.MethodPost {
				writeJSON(w, r, http.StatusOK, map[string]any{"ok": true})
				go func() {
					time.Sleep(30 * time.Millisecond)
					if e.srv != nil {
						_ = e.srv.Close()
					}
				}()
				return
			}
		default:
			writeJSON(w, r, http.StatusNotFound, map[string]any{"ok": false, "error": "Not found"})
		}
	})

	addr := fmt.Sprintf("%s:%d", engineHost, enginePort)
	e.srv = &http.Server{Addr: addr, Handler: mux}
	e.startCleanupLoop()

	go func() {
		if err := e.srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			client := &http.Client{Timeout: 800 * time.Millisecond}
			_, _ = client.Post("http://"+addr+"/shutdown", "application/json", nil)
			time.Sleep(300 * time.Millisecond)
			_ = e.srv.ListenAndServe()
		}
	}()
}

var (
	user32                = syscall.NewLazyDLL("user32.dll")
	procMessageBoxW       = user32.NewProc("MessageBoxW")
	procFindWindowW       = user32.NewProc("FindWindowW")
	procShowWindow        = user32.NewProc("ShowWindow")
	procSetForegroundWin  = user32.NewProc("SetForegroundWindow")
)

func bringAppToFront() {
	tPtr, _ := syscall.UTF16PtrFromString("NoobChart")
	hwnd, _, _ := procFindWindowW.Call(0, uintptr(unsafe.Pointer(tPtr)))
	if hwnd != 0 {
		_, _, _ = procShowWindow.Call(hwnd, 9) // SW_RESTORE
		_, _, _ = procSetForegroundWin.Call(hwnd)
	}
}

func registerURLScheme() {
	exe, err := os.Executable()
	if err != nil || exe == "" {
		return
	}
	baseKey := `HKCU\Software\Classes\noobchart`
	_ = exec.Command("reg", "add", baseKey, "/ve", "/t", "REG_SZ", "/d", "URL:NoobChart Protocol", "/f").Run()
	_ = exec.Command("reg", "add", baseKey, "/v", "URL Protocol", "/t", "REG_SZ", "/d", "", "/f").Run()
	cmdKey := baseKey + `\shell\open\command`
	_ = exec.Command("reg", "add", cmdKey, "/ve", "/t", "REG_SZ", "/d", fmt.Sprintf(`"%s" "%%1"`, exe), "/f").Run()
}

func forwardDeepLinkIfPresent(eng *localEngine) bool {
	for _, arg := range os.Args[1:] {
		if !strings.HasPrefix(strings.ToLower(strings.TrimSpace(arg)), "noobchart://") {
			continue
		}
		u, err := url.Parse(strings.TrimSpace(arg))
		if err != nil {
			return true
		}
		q := u.Query()
		if len(q) == 0 && u.Fragment != "" {
			if fq, err := url.ParseQuery(u.Fragment); err == nil {
				q = fq
			}
		}
		nonce := strings.TrimSpace(q.Get("nonce"))
		access := strings.TrimSpace(q.Get("access_token"))
		refresh := strings.TrimSpace(q.Get("refresh_token"))
		if len(nonce) < 8 || access == "" || refresh == "" {
			return true
		}
		payload, _ := json.Marshal(map[string]string{
			"nonce":         nonce,
			"access_token":  access,
			"refresh_token": refresh,
		})
		handoffURL := fmt.Sprintf("http://%s:%d/auth-handoff", engineHost, enginePort)
		client := &http.Client{Timeout: 1500 * time.Millisecond}
		resp, err := client.Post(handoffURL, "application/json", bytes.NewReader(payload))
		if err == nil {
			_ = resp.Body.Close()
			bringAppToFront()
			return true
		}
		// Running instance not found; seed into our own engine and launch normally
		eng.mu.Lock()
		eng.handoffs[nonce] = authHandoff{AccessToken: access, RefreshToken: refresh, At: time.Now()}
		eng.mu.Unlock()
		return false
	}
	return false
}

func showMessageBox(title, body string, flags uint32) int {
	tPtr, _ := syscall.UTF16PtrFromString(title)
	bPtr, _ := syscall.UTF16PtrFromString(body)
	ret, _, _ := procMessageBoxW.Call(0, uintptr(unsafe.Pointer(bPtr)), uintptr(unsafe.Pointer(tPtr)), uintptr(flags))
	return int(ret)
}

func openBrowserURL(rawURL string) {
	_ = exec.Command("rundll32", "url.dll,FileProtocolHandler", rawURL).Start()
}

func randomNonce() string {
	buf := make([]byte, 16)
	_, _ = rand.Read(buf)
	return hex.EncodeToString(buf)
}

const desktopBridgeScript = `
(function() {
  try {
    if (window !== window.top) return;
    var h = (window.location && window.location.hostname || '').toLowerCase();
    var p = (window.location && window.location.pathname || '').toLowerCase();
    if (h.indexOf('accounts.google.com') !== -1 || (h.endsWith('.supabase.co') && p.indexOf('/auth/') !== -1) || ((h === 'www.noobchart.com' || h === 'noobchart.com') && (p === '/login' || p === '/login.html' || p === '/signup' || p === '/signup.html'))) {
      if (typeof window.__ncWinRpc === 'function' && window.location.search.indexOf('desktop_handoff=') === -1) {
        window.__ncWinRpc('openExternalLogin', JSON.stringify({ nonce: '', url: window.location.href }));
        window.stop();
        window.history.back();
        return;
      }
    }
    if (h !== 'www.noobchart.com' && h !== 'noobchart.com') return;
  } catch (e) { return; }
  if (window.__NC_DESKTOP__) return;
  const version = "v.1.1.1.17";
  window.__NC_DESKTOP__ = { platform: "windows", arch: "x86_64", version: version, nativeTabs: true };
  window.__ncDesktopCache = {
    getBars: function(key, limit) {
      if (typeof window.__ncWinRpc !== 'function') return Promise.resolve(null);
      return Promise.race([
        window.__ncWinRpc('getBars', JSON.stringify({ key: key, limit: limit || 0 }))
          .then(function(raw) { return raw ? JSON.parse(raw) : null; })
          .catch(function() { return null; }),
        new Promise(function(resolve) { setTimeout(function() { resolve(null); }, 220); })
      ]);
    },
    putBars: function(key, bars) {
      if (!Array.isArray(bars) || !bars.length || typeof window.__ncWinRpc !== 'function') return;
      void window.__ncWinRpc('putBars', JSON.stringify({ key: key, bars: bars })).catch(function() {});
    }
  };
  window.__ncDesktopOpenExternalLogin = function(nonce, loginUrl) {
    if (typeof window.__ncWinRpc === 'function') {
      void window.__ncWinRpc('openExternalLogin', JSON.stringify({ nonce: nonce || '', url: loginUrl || '' })).catch(function() {});
    }
  };
  window.__ncDesktopCancelLogin = function() {
    if (typeof window.__ncWinRpc === 'function') {
      void window.__ncWinRpc('cancelExternalLogin', '{}').catch(function() {});
    }
  };
  window.__ncDesktopNewWindow = function(targetUrl) {
    if (typeof window.__ncWinRpc === 'function') {
      void window.__ncWinRpc('newWindow', JSON.stringify({ url: targetUrl || '' })).catch(function() {});
    }
  };
  document.addEventListener('DOMContentLoaded', function() {
    try {
      document.documentElement.style.overscrollBehavior = 'none';
      document.body.style.overscrollBehavior = 'none';
    } catch (e) {}
  });
})();
`

func isTrustedNoobchartURL(raw string) (string, bool) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return "", false
	}
	h := strings.ToLower(u.Hostname())
	if strings.EqualFold(u.Scheme, "https") && (h == "www.noobchart.com" || h == "noobchart.com") {
		return u.String(), true
	}
	return "", false
}

func resolveTargetURL() string {
	for _, arg := range os.Args[1:] {
		if strings.HasPrefix(arg, "--url=") {
			if safe, ok := isTrustedNoobchartURL(strings.TrimPrefix(arg, "--url=")); ok {
				return safe
			}
		}
	}
	return defaultChart
}

func runWindow(eng *localEngine, targetURL string) {
	dataDir := filepath.Join(os.Getenv("LOCALAPPDATA"), "NoobChart", "WebView2")
	_ = os.MkdirAll(dataDir, 0o755)

	w := webview2.NewWithOptions(webview2.WebViewOptions{
		Debug:     false,
		AutoFocus: true,
		DataPath:  dataDir,
		WindowOptions: webview2.WindowOptions{
			Title:  "NoobChart",
			Width:  1440,
			Height: 900,
			IconId: 1,
			Center: true,
		},
	})
	if w == nil {
		// Edge WebView2 missing: offer clean Microsoft WebView2 Runtime install + Edge app fallback
		res := showMessageBox(
			"NoobChart Desktop",
			"Microsoft Edge WebView2 Runtime is required for NoobChart Desktop.\n\nClick YES to install WebView2 Runtime automatically, or NO to launch in Edge App mode with the Local PC Engine active.",
			0x04|0x30, // MB_YESNO | MB_ICONWARNING
		)
		if res == 6 {
			openBrowserURL(webview2URL)
		} else {
			_ = exec.Command("cmd", "/c", "start", "msedge", "--app="+targetURL).Start()
			time.Sleep(30 * time.Minute)
		}
		return
	}
	defer w.Destroy()

	w.SetSize(1440, 900, webview2.HintNone)

	var loginMu sync.Mutex
	var activeNonce string
	startExternalLogin := func(nonce, loginURL string) {
		if nonce == "" {
			nonce = randomNonce()
		}
		target := fmt.Sprintf("https://www.noobchart.com/login?desktop_handoff=%s&next=%%2Fchart", url.QueryEscape(nonce))
		if loginURL != "" {
			if parsed, err := url.Parse(loginURL); err == nil {
				h := strings.ToLower(parsed.Hostname())
				if h == "www.noobchart.com" || h == "noobchart.com" {
					target = parsed.String()
				}
			}
		}
		loginMu.Lock()
		activeNonce = nonce
		loginMu.Unlock()
		openBrowserURL(target)

		go func(myNonce string) {
			client := &http.Client{Timeout: 1200 * time.Millisecond}
			pollURL := fmt.Sprintf("http://%s:%d/auth-handoff?nonce=%s", engineHost, enginePort, url.QueryEscape(myNonce))
			for i := 0; i < 650; i++ {
				time.Sleep(450 * time.Millisecond)
				loginMu.Lock()
				still := activeNonce == myNonce
				loginMu.Unlock()
				if !still {
					return
				}
				resp, err := client.Get(pollURL)
				if err != nil {
					continue
				}
				var data struct {
					OK           bool   `json:"ok"`
					AccessToken  string `json:"access_token"`
					RefreshToken string `json:"refresh_token"`
				}
				_ = json.NewDecoder(resp.Body).Decode(&data)
				_ = resp.Body.Close()
				if data.OK && data.AccessToken != "" && data.RefreshToken != "" {
					loginMu.Lock()
					activeNonce = ""
					loginMu.Unlock()
					tokenJSON, _ := json.Marshal(map[string]string{
						"access_token":  data.AccessToken,
						"refresh_token": data.RefreshToken,
						"nonce":         myNonce,
					})
					w.Dispatch(func() {
						bringAppToFront()
						w.Eval(fmt.Sprintf("window.__ncDesktopCompleteLogin && window.__ncDesktopCompleteLogin(%s);", string(tokenJSON)))
					})
					return
				}
			}
		}(nonce)
	}

	w.Init(desktopBridgeScript)
	_ = w.Bind("__ncWinRpc", func(action string, payloadRaw string) string {
		switch action {
		case "getBars":
			var p struct {
				Key   string `json:"key"`
				Limit int    `json:"limit"`
			}
			_ = json.Unmarshal([]byte(payloadRaw), &p)
			if entry, ok := eng.getBars(p.Key, p.Limit); ok {
				raw, _ := json.Marshal(map[string]any{"ok": true, "at": entry.At, "bars": entry.Bars})
				return string(raw)
			}
			return ""
		case "putBars":
			var p struct {
				Key  string            `json:"key"`
				Bars []json.RawMessage `json:"bars"`
			}
			if json.Unmarshal([]byte(payloadRaw), &p) == nil {
				eng.putBars(p.Key, p.Bars)
			}
			return "{\"ok\":true}"
		case "openExternalLogin":
			var p struct {
				Nonce string `json:"nonce"`
				URL   string `json:"url"`
			}
			_ = json.Unmarshal([]byte(payloadRaw), &p)
			startExternalLogin(p.Nonce, p.URL)
			return "{\"ok\":true}"
		case "cancelExternalLogin":
			loginMu.Lock()
			activeNonce = ""
			loginMu.Unlock()
			return "{\"ok\":true}"
		case "newWindow":
			var p struct {
				URL string `json:"url"`
			}
			_ = json.Unmarshal([]byte(payloadRaw), &p)
			u, ok := isTrustedNoobchartURL(p.URL)
			if !ok {
				u = fmt.Sprintf("https://www.noobchart.com/chart?nc_win=w%d&global_sync=0", time.Now().UnixMilli())
			}
			if exe, err := os.Executable(); err == nil {
				_ = exec.Command(exe, "--child", "--url="+u).Start()
			}
			return "{\"ok\":true}"
		default:
			return ""
		}
	})

	w.Navigate(targetURL)
	w.Run()
}

func main() {
	isChild := false
	for _, a := range os.Args[1:] {
		if a == "--child" {
			isChild = true
			break
		}
	}

	eng := newLocalEngine()
	if forwardDeepLinkIfPresent(eng) {
		return
	}
	go registerURLScheme()
	if !isChild {
		eng.start()
	}
	runWindow(eng, resolveTargetURL())
}
