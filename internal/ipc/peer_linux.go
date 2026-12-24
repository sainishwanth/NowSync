package ipc

import "golang.org/x/sys/unix"

func sameUser(fd int, uid uint32) bool {
	cred, err := unix.GetsockoptUcred(fd, unix.SOL_SOCKET, unix.SO_PEERCRED)
	return err == nil && cred.Uid == uid
}
