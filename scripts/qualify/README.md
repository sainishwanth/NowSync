Windows qualification for an unsigned NowSync pre-release

The builds are not signed. This is a pre-release. windows.ps1 does not sign them, and it does not contact a ServiceNow instance.

Run it on a clean Windows 11 machine as a standard user, in 64-bit Windows PowerShell 5.1. Do not use an elevated window. No extra modules are required. The primary flow was tested in a Windows 11 VM with two version labels on the same source build. This checks binary replacement, not whether an older service can open an upgraded queue. Do not roll back across incompatible queue versions.

Each argument is an unpacked build folder with nowsync.exe at the top. The new build must report a higher three-part version than the old one. A program that reports "dev" is refused. If SHA256SUMS is in the folder, every file it lists is checked. If it is absent, that step is SKIP.

The script uses the real per-user folders and HKCU. Unset NOWSYNC_ROOT before you start. It stops if nowsync is already running, or if any of these already exist: the program folder, the data folder, the settings folder, the workspace, or a com.nowsync.host key for Chrome, Brave, Chromium, or Edge. It will not delete a folder it did not create.

It installs the old build with:

  nowsync.exe install --browser edge --extension-id fkkjlbnipecgbggiglbjmjhidjjemmgp

That id is defaultExtension in cmd/nowsync/install.go. Naming --browser edge registers Edge even when Edge has not been started. The other three browsers are not registered. The host key is:

  HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.nowsync.host

The script then checks version, that registry value, doctor, start, and stop. Start is "nowsync status --start" on the installed program, because that is what launches the service. Stop is "nowsync stop".

Doctor starts the service. On a machine with no connected browser and no editor it exits 1. That is PASS when the only problems are "no browser is connected", "the browser is connected, but to no instance", and "no editor is connected or configured". Any other problem is FAIL. Do not connect an instance for this run.

It then updates from the old folder to the new one, rolls back, overwrites the installed nowsync.exe with a few junk bytes, and repairs it with the old build's "install --repair". It uninstalls, checks what is left, installs the new build again, and uninstalls that too.

Every native exit code is read explicitly. PowerShell does not throw when nowsync.exe fails.

A step prints PASS, FAIL, or SKIP and a reason. SKIP does not fail the run. The process exits 1 if any step is FAIL. Later steps are SKIP after the first FAIL. Cleanup still runs if an install was started: it stops the service and uninstalls, using an unpacked nowsync.exe so Windows can delete the installed copy. It deletes only files that uninstall reported as moved and whose names start with nowsync-old-. It never deletes a directory itself. If uninstall leaves a damaged program because the checksum no longer matches install.json, the cleanup step fails and names the file. Delete that file yourself.

After a successful run the program folder and the Edge host key are gone. The data folder under LocalAppData\NowSync is still there. That is the queue uninstall keeps. This script does not delete it. Settings and the workspace are not created by these steps, and the leftovers check fails if they appear.

Results are JSON. The default file is nowsync-qualify-windows.json in the current directory. It records the Windows build, both build versions, the steps, and whether the run passed. Pass -Result to choose the path. If that file is already there, the run stops and does not change it. The same rule applies to nowsync-qualify-second.json.

Second account

The pipe exists only while the first user's service is running. Start the primary run with a wait, and in that window run the script as a different standard user.

  powershell.exe -NoProfile -File windows.ps1 -OldBuild C:\qualify\old -NewBuild C:\qualify\new -WaitForSecondUserSeconds 600 -Handoff C:\Users\Public\nowsync-qualify-handoff.json

The script prints the command for the other account. As that user:

  powershell.exe -NoProfile -File windows.ps1 -SecondUser -Handoff C:\Users\Public\nowsync-qualify-handoff.json

That mode only checks two things. The first user's data folder (LocalAppData\NowSync, from the handoff) must not be readable. The named pipe from "nowsync status" must refuse this account. It does not install or delete anything. Its JSON is nowsync-qualify-second.json unless you pass -Result. A missing pipe is FAIL, not a pass, because access was not tested.

If the wait ends with no result, the primary step fails and cleanup stops the service. You can also pass -Folder and -Pipe yourself. The handoff is what carries the build versions into the second JSON file.

The handoff path has to be a new file. If that file is already there, or a done marker is already beside it (the same path plus .done), the step fails and leaves both alone. A done marker from an earlier run is not a pass. The second account writes the marker only when that path is free, and it does not overwrite a marker that is already there. Afterwards this run deletes the handoff it created. It deletes the marker only when the marker appeared after that handoff.

Windows may block the unsigned exe the first time it runs. The script calls Unblock-File, which only removes the download mark. It does not make the build trusted. Allow the program if SmartScreen asks, or the step fails after five minutes.
