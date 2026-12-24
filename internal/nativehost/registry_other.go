//go:build !windows

package nativehost

func userRegistry() registry { return nil }
