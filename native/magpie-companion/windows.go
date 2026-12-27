//go:build windows

package main

import (
	"errors"
	"syscall"
	"time"
	"unsafe"
)

// windowsRegistryProxy reads the per-user WinINET proxy switches (read-only).  The companion
// only reports them to the plugin; it never changes the user's proxy settings.
func windowsRegistryProxy() (bool, string, string, string, error) {
	const (
		hkeyCurrentUser = 0x80000001
		keyRead         = 0x20019
		regSZ           = 1
		regExpandSZ     = 2
		regDWORD        = 4
	)
	subkey, err := syscall.UTF16PtrFromString(`Software\Microsoft\Windows\CurrentVersion\Internet Settings`)
	if err != nil {
		return false, "", "", "", err
	}
	var key uintptr
	if status, _, _ := procRegOpenKeyExW.Call(hkeyCurrentUser, uintptr(unsafe.Pointer(subkey)), 0, keyRead, uintptr(unsafe.Pointer(&key))); status != 0 {
		return false, "", "", "", errors.New("cannot open the internet settings key")
	}
	defer procRegCloseKey.Call(key)

	readString := func(name string) string {
		valueName, verr := syscall.UTF16PtrFromString(name)
		if verr != nil {
			return ""
		}
		var kind uint32
		var size uint32 = 0
		if status, _, _ := procRegQueryValueExW.Call(key, uintptr(unsafe.Pointer(valueName)), 0, uintptr(unsafe.Pointer(&kind)), 0, uintptr(unsafe.Pointer(&size))); status != 0 || (kind != regSZ && kind != regExpandSZ) || size == 0 {
			return ""
		}
		if size > 8192 {
			size = 8192
		}
		buf := make([]uint16, size/2+1)
		size = uint32(len(buf) * 2)
		if status, _, _ := procRegQueryValueExW.Call(key, uintptr(unsafe.Pointer(valueName)), 0, uintptr(unsafe.Pointer(&kind)), uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&size))); status != 0 {
			return ""
		}
		return syscall.UTF16ToString(buf)
	}

	enabled := false
	enableName, _ := syscall.UTF16PtrFromString("ProxyEnable")
	var kind uint32
	var data [4]byte
	size := uint32(len(data))
	if status, _, _ := procRegQueryValueExW.Call(key, uintptr(unsafe.Pointer(enableName)), 0, uintptr(unsafe.Pointer(&kind)), uintptr(unsafe.Pointer(&data[0])), uintptr(unsafe.Pointer(&size))); status == 0 && kind == regDWORD && size >= 4 {
		enabled = data[0]|data[1]|data[2]|data[3] != 0
	}
	return enabled, readString("ProxyServer"), readString("ProxyOverride"), readString("AutoConfigURL"), nil
}

var (
	advapi32             = syscall.NewLazyDLL("advapi32.dll")
	user32               = syscall.NewLazyDLL("user32.dll")
	kernel32             = syscall.NewLazyDLL("kernel32.dll")
	procRegOpenKeyExW    = advapi32.NewProc("RegOpenKeyExW")
	procRegQueryValueExW = advapi32.NewProc("RegQueryValueExW")
	procRegCloseKey      = advapi32.NewProc("RegCloseKey")
	procOpenClipboard    = user32.NewProc("OpenClipboard")
	procCloseClipboard   = user32.NewProc("CloseClipboard")
	procEmptyClipboard   = user32.NewProc("EmptyClipboard")
	procSetClipboardData = user32.NewProc("SetClipboardData")
	procGlobalAlloc      = kernel32.NewProc("GlobalAlloc")
	procGlobalLock       = kernel32.NewProc("GlobalLock")
	procGlobalUnlock     = kernel32.NewProc("GlobalUnlock")
	procGlobalFree       = kernel32.NewProc("GlobalFree")
	procMoveMemory       = kernel32.NewProc("RtlMoveMemory")
)

const (
	cfUnicodeText = 13
	gmemMoveable  = 0x0002
)

// setClipboardText puts plain text on the Windows clipboard (CF_UNICODETEXT).  The caller is the
// plugin script answering a click on a Copy button; nothing is read from the clipboard.
func setClipboardText(text string) error {
	utf16, err := syscall.UTF16FromString(text)
	if err != nil || len(utf16) == 0 {
		return errors.New("text cannot be put on the clipboard")
	}
	// OpenClipboard can fail briefly while another program holds it; try a few times.
	var opened uintptr
	for attempt := 0; attempt < 8; attempt++ {
		opened, _, _ = procOpenClipboard.Call(0)
		if opened != 0 {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if opened == 0 {
		return errors.New("clipboard is busy")
	}
	defer procCloseClipboard.Call()
	procEmptyClipboard.Call()
	size := uintptr(len(utf16) * 2)
	mem, _, _ := procGlobalAlloc.Call(gmemMoveable, size)
	if mem == 0 {
		return errors.New("clipboard memory unavailable")
	}
	ptr, _, _ := procGlobalLock.Call(mem)
	if ptr == 0 {
		procGlobalFree.Call(mem)
		return errors.New("clipboard memory unavailable")
	}
	// Copy through RtlMoveMemory so no uintptr is turned back into a Go pointer.
	procMoveMemory.Call(ptr, uintptr(unsafe.Pointer(&utf16[0])), size)
	procGlobalUnlock.Call(mem)
	if handle, _, _ := procSetClipboardData.Call(cfUnicodeText, mem); handle == 0 {
		procGlobalFree.Call(mem)
		return errors.New("clipboard refused the text")
	}
	// The clipboard owns mem now; it must not be freed here.
	return nil
}
