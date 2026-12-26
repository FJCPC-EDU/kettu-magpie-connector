//go:build !windows

package main

import "errors"

func windowsRegistryProxy() (bool, string, string, string, error) {
	return false, "", "", "", nil
}

func setClipboardText(string) error {
	return errors.New("clipboard copy is only supported on Windows by this build")
}
