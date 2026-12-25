package install

import "golang.org/x/sys/unix"

func computer() string {
	var u unix.Utsname
	_ = unix.Uname(&u)
	return linuxComputer(unix.ByteSliceToString(u.Machine[:]))
}
