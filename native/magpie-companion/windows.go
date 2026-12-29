//go:build windows

package main

import (
	"errors"
	"runtime"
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
	procMoveMemory       = kernel32.NewProc("RtlMoveMemory")
	procCreateWindow     = user32.NewProc("CreateWindowExW")
)

type clipboardCall func(...uintptr) (uintptr, uintptr, error)

type clipboardAPI struct {
	alloc, lock, unlock, free clipboardCall
	open, empty, set, close   clipboardCall
	owner                     func() uintptr
	destroy                   clipboardCall
	fill                      func(uintptr, []uint16)
}

var clipboard = clipboardAPI{
	alloc:  kernel32.NewProc("GlobalAlloc").Call,
	lock:   kernel32.NewProc("GlobalLock").Call,
	unlock: kernel32.NewProc("GlobalUnlock").Call,
	free:   kernel32.NewProc("GlobalFree").Call,
	open:   user32.NewProc("OpenClipboard").Call,
	empty:  user32.NewProc("EmptyClipboard").Call,
	set:    user32.NewProc("SetClipboardData").Call,
	close:  user32.NewProc("CloseClipboard").Call,
	// EmptyClipboard with a NULL owner can make SetClipboardData fail. Use a message-only window.
	owner: func() uintptr {
		const hwndMessage = ^uintptr(2) // HWND_MESSAGE (-3)
		class, _ := syscall.UTF16PtrFromString("STATIC")
		hwnd, _, _ := procCreateWindow.Call(0, uintptr(unsafe.Pointer(class)), 0, 0, 0, 0, 0, 0, hwndMessage, 0, 0, 0)
		return hwnd
	},
	destroy: user32.NewProc("DestroyWindow").Call,
	fill: func(ptr uintptr, text []uint16) {
		procMoveMemory.Call(ptr, uintptr(unsafe.Pointer(&text[0])), uintptr(len(text)*2))
	},
}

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
	return clipboard.put(utf16)
}

func (c clipboardAPI) put(text []uint16) error {
	mem, _, _ := c.alloc(gmemMoveable, uintptr(len(text)*2))
	if mem == 0 {
		return errors.New("clipboard memory unavailable")
	}
	defer func() {
		if mem != 0 {
			c.free(mem)
		}
	}()
	ptr, _, _ := c.lock(mem)
	if ptr == 0 {
		return errors.New("clipboard memory unavailable")
	}
	c.fill(ptr, text)
	// The final successful GlobalUnlock returns zero with ERROR_SUCCESS.
	if locked, _, err := c.unlock(mem); locked != 0 || err != syscall.Errno(0) {
		return errors.New("clipboard memory unlock failed")
	}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	owner := c.owner()
	if owner == 0 {
		return errors.New("clipboard owner unavailable")
	}
	defer c.destroy(owner)
	for attempt := 0; attempt < 8; attempt++ {
		if opened, _, _ := c.open(owner); opened != 0 {
			defer c.close()
			if emptied, _, _ := c.empty(); emptied == 0 {
				return errors.New("clipboard could not be emptied")
			}
			if handle, _, _ := c.set(cfUnicodeText, mem); handle == 0 {
				return errors.New("clipboard refused the text")
			}
			mem = 0 // SetClipboardData transferred ownership to Windows.
			return nil
		}
		time.Sleep(25 * time.Millisecond)
	}
	return errors.New("clipboard is busy")
}
