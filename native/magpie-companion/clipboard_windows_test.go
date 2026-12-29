package main

import (
	"strings"
	"syscall"
	"testing"
)

func TestClipboardOwnership(t *testing.T) {
	for _, tc := range []struct{ fail, want string }{
		{"alloc", "alloc"},
		{"lock", "alloc lock free"},
		{"unlock", "alloc lock fill unlock free"},
		{"owner", "alloc lock fill unlock owner free"},
		{"open", "alloc lock fill unlock owner open open open open open open open open destroy free"},
		{"empty", "alloc lock fill unlock owner open empty close destroy free"},
		{"set", "alloc lock fill unlock owner open empty set close destroy free"},
		{"", "alloc lock fill unlock owner open empty set close destroy"},
	} {
		var calls []string
		call := func(name string) clipboardCall {
			return func(args ...uintptr) (uintptr, uintptr, error) {
				calls = append(calls, name)
				if (name == "open" || name == "destroy") && args[0] != 42 {
					t.Fatalf("%s: wrong clipboard owner %v", name, args)
				}
				if name == tc.fail {
					return 0, 0, syscall.EINVAL
				}
				if name == "unlock" {
					return 0, 0, syscall.Errno(0)
				}
				return 1, 0, syscall.Errno(0)
			}
		}
		api := clipboardAPI{
			alloc: call("alloc"), lock: call("lock"), unlock: call("unlock"), free: call("free"),
			open: call("open"), empty: call("empty"), set: call("set"), close: call("close"),
			owner: func() uintptr {
				calls = append(calls, "owner")
				if tc.fail == "owner" {
					return 0
				}
				return 42
			},
			destroy: call("destroy"),
			fill:    func(uintptr, []uint16) { calls = append(calls, "fill") },
		}
		err := api.put([]uint16{'x', 0})
		if (err != nil) != (tc.fail != "") || strings.Join(calls, " ") != tc.want {
			t.Errorf("failure %q: %v, %v", tc.fail, calls, err)
		}
	}
}
