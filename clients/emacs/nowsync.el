;;; nowsync.el --- Edit ServiceNow scripts through NowSync -*- lexical-binding: t; -*-

;; Copyright (c) 2026 NowSync contributors
;; Version: 0.3.0
;; Package-Requires: ((emacs "28.1"))
;; Keywords: tools, languages

;;; Commentary:

;; Turn on `nowsync-mode' and open a script from the browser.  Saving writes the
;; local file only.  `nowsync-push' shows a review and sends the text after a yes.
;; README.md has the setup and the list of commands.

;;; Code:

(require 'cl-lib)
(require 'subr-x)
(require 'tabulated-list)
(require 'diff-mode)

(defgroup nowsync nil
  "Edit ServiceNow scripts through NowSync."
  :group 'tools :prefix "nowsync-")

(defcustom nowsync-command '("nowsync")
  "The nowsync program and its first arguments, without \"connect\".
A bare name is looked up in the absolute folders of `exec-path' only."
  :type '(repeat string))

(defface nowsync-warning '((t :inherit warning))
  "Face of files with local changes.")

(defvar nowsync-command-map
  (let ((map (make-sparse-keymap)))
    (pcase-dolist (`(,key . ,command)
                   '(("p" . nowsync-push) ("d" . nowsync-diff) ("r" . nowsync-refresh) ("c" . nowsync-conflict)
                     ("h" . nowsync-history) ("q" . nowsync-queue) ("u" . nowsync-report) ("i" . nowsync-info)
                     ("e" . nowsync-explorer) ("o" . nowsync-open) ("P" . nowsync-pull) ("s" . nowsync-status)))
      (define-key map key command))
    map)
  "Commands of NowSync.  Bind this map to a key of your choice.")
(fset 'nowsync-command-map nowsync-command-map)


(defvar nowsync--reason nil "Why there is no connection.")
(defvar nowsync--handlers)

;;;; What the user is told.  Script text never gets here.

(defconst nowsync--script-hint
  ". One possible cause: the instance refused the script with HTTP 403, because even an admin may need the snc_required_script_writer_permission role")

(defconst nowsync--outcomes
  `(("account_ambiguous" . "two browsers are signed in with different accounts. Open the field from the one you want to use")
    ("approval_expired" . "the review is too old. Push again to get a new one")
    ("busy" . "too many operations are running. Wait a moment and try again")
    ("capture_unknown" . "the entry in the update set could not be confirmed. Check the update set on the instance")
    ("default_set" . "the current update set is Default. Choose another one in ServiceNow")
    ("default_set_unknown" . "the browser did not say whether the current update set is the Default one. Update the extension, and check that you may read the update set")
    ("delivery_unknown" . ,(concat "the instance did not confirm the update" nowsync--script-hint))
    ("disconnected" . "the connection to the service ended. Try again")
    ("field_read_only" . "NowSync cannot push this field")
    ("file_unavailable" . "the file cannot be read or written, or is not UTF-8. Check that it exists and is not locked")
    ("history_not_found" . "this saved version no longer exists. List them again")
    ("identity_changed" . "the browser is signed in with another account than the one this file was opened with. Open the field from the browser again")
    ("instance_unavailable" . "the instance did not answer the browser. Check it there")
    ("internal_error" . "the service failed. Run nowsync doctor")
    ("invalid_config" . "the settings of nowsync are not valid. Run nowsync config list")
    ("invalid_reply" . "an unexpected answer. Update nowsync, the browser extension and nowsync.el")
    ("job_not_found" . "this job no longer exists. Run nowsync-queue again")
    ("list_changed" . "entries were added or removed while the update set was read. Wait until nobody changes it and try again")
    ("no_change" . "the instance already has this text")
    ("no_conflict" . "the instance still has the text that your file is based on. There is no conflict. If a push you gave up still blocks this file, run nowsync conflict <file> --keep local in a terminal")
    ("not_connected" . "not connected. Run nowsync-start")
    ("not_in_workspace" . "this file does not belong to a ServiceNow record. Open the field from the browser first")
    ("not_sent" . "it never left the browser, so the instance still has the old text")
    ("not_signed_in" . "the browser is not signed in to this instance. Sign in and try again")
    ("operation_reused" . "this push was already submitted. Run nowsync-queue")
    ("overlap_possible" . "someone else may have edited the record at the same time. Run nowsync-diff")
    ("production" . "the production check blocked this push. Only for a known development or test instance: nowsync push not-production <origin>. If it is already marked, update the clients and review again")
    ("provider_disconnected" . "the browser disconnected during the request. Try again")
    ("provider_outdated" . "the browser extension does not know this operation. Update it")
    ("provider_read_only" . "the connected browser extension cannot push. Update it")
    ("search_replaced" . "another search was started. Try again")
    ("provider_unavailable" . "no browser is connected to this instance (open it in your browser and connect it with the NowSync extension), or an update set switch or an earlier push is not finished; wait two minutes or open the NowSync popup to check")
    ("push_disabled" . "push is off for this instance. To allow it run nowsync push enable")
    ("queue_full" . "the local queue is full. List its jobs with nowsync-queue, save a text with nowsync job export and make room with nowsync job discard")
    ("scope_not_found" . "no scope with this name is visible. Check the technical name and your roles")
    ("scope_unknown" . "the scope of the session or the record is unknown. Check it in ServiceNow")
    ("set_changed" . "the current update set is another one than before. Push again to review it")
    ("set_closed" . "the current update set is not in progress. Choose another one in ServiceNow")
    ("set_scope_unknown" . "NowSync cannot read which application the current update set belongs to. Check the application of the set and your access to it in ServiceNow, then push again. If the read only failed just now, pushing again is enough")
    ("set_unknown" . "no current update set can be seen, or it could not be read just now. Choose one in ServiceNow if there is none, and try again")
    ("stale_base" . "the record on the instance has changed, maybe also this text, or an earlier push can still arrive. Run nowsync-conflict")
    ("tab_unavailable" . "the browser has no usable tab for this instance. Open the instance in a tab")
    ("timeout" . "no answer in time. Try again")
    ("too_large" . "the text is too large to transfer")
    ("unresolved_push" . "an earlier push of this record has no known result. Run nowsync-queue to check it")
    ("unsaved_edits" . "an editor has unsaved edits of this file, or did not answer. Save them first")
    ("unsupported" . "the running service does not support this. Update nowsync and run nowsync stop")
    ("unsupported_field" . "NowSync does not handle this table and field, or the record's class is hidden or does not match the table")
    ("update_rejected" . "NowSync's last check stopped this push and nothing was sent. The record, user, scope or update set may no longer match the review. Push again to get a new one")
    ("wrong_scope" . "the current scope is not the scope of this record. Change it in ServiceNow")
    ("wrong_state" . "this job has changed. Run nowsync-queue to see its state")))

(defconst nowsync--access
  '(("denied" . "access to this field was denied. Check your roles on the instance")
    ("hidden" . "the instance does not show this field. Check your roles on the instance")
    ("missing" . "the record or field does not exist on the instance")))

(defun nowsync--explain (err)
  "Return the sentence for ERR, an alist with an outcome."
  (let ((outcome (alist-get 'outcome err)))
    (cond
     ((equal outcome "incompatible_major")
      (if (equal (alist-get 'upgrade err) "client")
          "nowsync.el is too old for the nowsync service. Update it"
        "the nowsync service is too old for nowsync.el. Update nowsync, then run nowsync stop"))
     ((and (equal outcome "not_connected") nowsync--reason) (concat "not connected: " nowsync--reason))
     ((cdr (assoc (alist-get 'access err) nowsync--access)))
     ((cdr (assoc outcome nowsync--outcomes)))
     (t "the service refused the request"))))

(defun nowsync--say (text &optional warning)
  "Tell the user TEXT, in the warning face if WARNING."
  (message "%s" (concat "NowSync: " (if warning (propertize text 'face 'nowsync-warning) text))))
(defun nowsync--warn (text) "Warn the user with TEXT." (nowsync--say text t))


;;;; JSON-RPC 2.0 in both directions, one message per line

(cl-defstruct nowsync--peer
  write                                 ; sends a string
  handlers                              ; alist: method . (types of the parameters . function)
  parts (serial 0) closed
  (waiting (make-hash-table :test #'eql)))

(defun nowsync--send (peer message)
  "Send MESSAGE, an alist, to PEER."
  (funcall (nowsync--peer-write peer) (concat (json-serialize (cons '(jsonrpc . "2.0") message) :false-object :false) "\n")))

(defun nowsync--ask (peer method params timeout done)
  "Request METHOD with PARAMS from PEER, waiting TIMEOUT seconds.
Call DONE with an error and a result exactly once."
  (if (nowsync--peer-closed peer)
      (funcall done '((outcome . "disconnected")) nil)
    (let* ((id (cl-incf (nowsync--peer-serial peer)))
           (waiting (nowsync--peer-waiting peer))
           timer
           (finish (lambda (err result)
                     (remhash id waiting)
                     (cancel-timer timer)
                     (funcall done err result))))
      (setq timer (run-at-time timeout nil (lambda () (when (gethash id waiting) (funcall finish '((outcome . "timeout")) nil)))))
      (puthash id finish waiting)
      (nowsync--send peer `((id . ,id) (method . ,method) (params . ,params))))))

(defun nowsync--close (peer)
  "End everything that waits for PEER."
  (setf (nowsync--peer-closed peer) t)
  (dolist (finish (hash-table-values (nowsync--peer-waiting peer)))
    (funcall finish '((outcome . "disconnected")) nil)))

(defun nowsync--feed (peer chunk)
  "Take CHUNK, output of PEER in whatever pieces it arrives."
  (let ((from 0) at)
    (while (setq at (string-search "\n" chunk from))
      (push (substring chunk from at) (nowsync--peer-parts peer))
      (let ((line (apply #'concat (nreverse (nowsync--peer-parts peer)))))
        (setf (nowsync--peer-parts peer) nil)
        (setq from (1+ at))
        (unless (string-blank-p line) (nowsync--receive peer line))))
    (when (< from (length chunk)) (push (substring chunk from) (nowsync--peer-parts peer)))))

(defun nowsync--refuse (peer id code outcome)
  "Answer the request ID of PEER with the error CODE and OUTCOME."
  (nowsync--send peer `((id . ,(or id :null)) (error . ((code . ,code) (message . ,outcome) (data . ((outcome . ,outcome))))))))

(defun nowsync--parse (text)
  "Return the JSON in TEXT, which holds UTF-8 bytes."
  (json-parse-string (decode-coding-string text 'utf-8 t) :object-type 'alist :array-type 'list :null-object nil :false-object :false))

(defun nowsync--receive (peer line)
  "Handle LINE, one message of PEER."
  (let ((message (condition-case nil (nowsync--parse line) (error 'bad))))
    (cond
     ((eq message 'bad) (nowsync--refuse peer nil -32700 "parse_error"))
     ((not (consp (car-safe message))) (nowsync--refuse peer nil -32600 "invalid_request"))
     ((alist-get 'method message) (nowsync--serve peer message))
     (t
      (when-let* ((finish (gethash (alist-get 'id message) (nowsync--peer-waiting peer)))) ; otherwise too late
        (if-let* ((err (alist-get 'error message)))
            (let ((data (alist-get 'data err)))
              (funcall finish (if (alist-get 'outcome data) data '((outcome . "invalid_reply"))) nil))
          (if (assq 'result message)
              (funcall finish nil (alist-get 'result message))
            (funcall finish '((outcome . "invalid_reply")) nil))))))))

(defun nowsync--acceptable (types params)
  "Whether PARAMS has exactly the members in TYPES, an alist of names and types."
  (and (= (length types) (length params))
       (cl-every (pcase-lambda (`(,name . ,type))
                   (let ((member (assq name params)))
                     (and member (pcase type
                                   ('string (stringp (cdr member)))
                                   ('boolean (memq (cdr member) '(t :false)))
                                   ('number (integerp (cdr member)))
                                   ('list (listp (cdr member)))))))
                 types)))

(defun nowsync--serve (peer message)
  "Answer MESSAGE, a request of PEER."
  (let* ((id (alist-get 'id message))
         (handler (alist-get (alist-get 'method message) (nowsync--peer-handlers peer) nil nil #'equal))
         answered
         (reply (lambda (result)
                  (unless (or answered (nowsync--peer-closed peer))
                    (setq answered t)
                    (nowsync--send peer `((id . ,id) (result . ,result)))))))
    (cond
     ((null id))                        ; The contract has no notifications to an editor.
     ((not (or (stringp id) (integerp id))) (nowsync--refuse peer nil -32600 "invalid_request"))
     ((cl-set-difference (mapcar #'car message) '(jsonrpc id method params)) (nowsync--refuse peer id -32600 "invalid_request"))
     ((not handler) (nowsync--refuse peer id -32601 "method_not_found"))
     ((not (nowsync--acceptable (car handler) (alist-get 'params message))) (nowsync--refuse peer id -32602 "invalid_params"))
     (t (condition-case nil
            (funcall (cdr handler) (alist-get 'params message) reply)
          (error (unless answered (setq answered t) (nowsync--refuse peer id -32603 "internal_error"))))))))


;;;; The one connection of this Emacs: a "nowsync connect" child

(defconst nowsync--calls
  ;; With their time limits in seconds.  The service itself waits up to 20 seconds
  ;; for each answer of the browser.  A commit needs several of them.
  '(("conflict.resolve" . 40) ("edit.cancel" . 40) ("edit.commit" . 180) ("edit.review" . 60) ("edit.stage" . 40)
    ("editor.register" . 10) ("field.diff" . 40) ("field.refresh" . 40) ("history.list" . 10) ("history.read" . 10)
    ("job.list" . 10) ("job.reconcile" . 60) ("push.status" . 10) ("report.updates" . 300) ("workspace.resolve" . 10)))

(defvar nowsync--delays '(1 2 4 8 16 30 30 30) "Seconds before each new attempt.  After the last one the user decides.")
(defvar nowsync--state 'stopped "One of stopped, connecting, connected, waiting and failed.")
(defvar nowsync--root nil "The workspace folder that the service named.")
(defvar nowsync--protocol nil)
(defvar nowsync--link nil "The child in use.")
(defvar nowsync--attempts 0)
(defvar nowsync--timer nil)
(defvar nowsync--callers nil "Functions that wait for a connection.")

(cl-defstruct nowsync--link process peer errors since enabled reason)

(defun nowsync--set (state &optional reason)
  "Change to STATE because of REASON, and answer those who wait."
  (setq nowsync--state state nowsync--reason reason)
  (force-mode-line-update t)
  (when (memq state '(connected failed stopped))
    (let ((callers (nreverse nowsync--callers)))
      (setq nowsync--callers nil)
      (dolist (done callers) (funcall done (unless (eq state 'connected) '((outcome . "not_connected"))))))))

(defun nowsync--drop ()
  "End the child.  Nothing it still sends has an effect."
  (when nowsync--timer (cancel-timer nowsync--timer) (setq nowsync--timer nil))
  (when-let* ((link nowsync--link))
    (setq nowsync--link nil)
    (when (process-live-p (nowsync--link-process link)) (delete-process (nowsync--link-process link)))
    (when (buffer-live-p (nowsync--link-errors link))
      (when-let* ((pipe (get-buffer-process (nowsync--link-errors link)))) (delete-process pipe))
      (kill-buffer (nowsync--link-errors link)))
    (nowsync--close (nowsync--link-peer link))))

(defun nowsync--fail (reason)
  "Give up because of REASON."
  (nowsync--drop)
  (setq nowsync--attempts 0)
  (nowsync--set 'failed reason)
  (nowsync--warn reason))

(defun nowsync--lost (link)
  "Try again later, because LINK has ended."
  (let* ((said (and (buffer-live-p (nowsync--link-errors link))
                    (car (last (split-string (with-current-buffer (nowsync--link-errors link) (buffer-string)) "[\r\n]+" t)))))
         (reason (cond ((nowsync--link-reason link))
                       ((and said (string-match-p "\\`\\(daemon failed to start: \\|permission refused\\'\\)" said)) said)
                       (t "the connection to the service ended"))))
    ;; A connection that lasted a minute was a good one: count attempts from zero.
    (when (and (nowsync--link-since link) (> (- (float-time) (nowsync--link-since link)) 60)) (setq nowsync--attempts 0))
    (nowsync--drop)
    (let ((delay (nth nowsync--attempts nowsync--delays)))
      (cl-incf nowsync--attempts)
      (if (not delay)
          (nowsync--fail (concat reason ". Run nowsync doctor, then nowsync-start"))
        (nowsync--set 'waiting reason)
        (setq nowsync--timer (run-at-time delay nil (lambda () (when (eq nowsync--state 'waiting) (nowsync--connect)))))))))

(defun nowsync--program ()
  "Return the full path of the program, or nil.
A bare name is not looked up in relative folders, because on some systems that
would start a program of the project that is open."
  (let ((name (car nowsync-command)))
    (if (file-name-directory name)
        (let ((path (expand-file-name name))) (and (file-executable-p path) (not (file-directory-p path)) path))
      ;; With an empty list `locate-file' would use the current folder.
      (when-let* ((folders (cl-remove-if-not (lambda (folder) (and folder (file-name-absolute-p folder) (not (file-remote-p folder)))) exec-path)))
        (locate-file name folders exec-suffixes #'file-executable-p)))))

(defun nowsync--spawn (arguments output ended &optional errors)
  "Start the program with ARGUMENTS and return the process.
Call OUTPUT with each piece of output, and ENDED with the process at the end.
The buffer ERRORS gets the diagnostics."
  (let ((default-directory (expand-file-name "~/")) ; The current buffer can be on another computer.
        (process-environment (default-value 'process-environment))
        (exec-path (default-value 'exec-path)))
    (let ((process (make-process
                    :name "nowsync" :connection-type 'pipe :coding 'binary :noquery t
                    :command (append (list (or (nowsync--program) (error "The program %s was not found" (car nowsync-command)))) (cdr nowsync-command) arguments)
                    :stderr errors
                    :filter (lambda (_ chunk) (funcall output chunk))
                    :sentinel (lambda (process _) (unless (process-live-p process) (funcall ended process))))))
      (when-let* ((pipe (and errors (get-buffer-process errors))))
        (set-process-query-on-exit-flag pipe nil)
        (set-process-sentinel pipe #'ignore))
      process)))

(defun nowsync--greet (link)
  "Agree with the service on the operations of LINK, then register."
  (let* ((peer (nowsync--link-peer link))
         (needed (cons "editor.register" (mapcar #'car nowsync--handlers)))
         (wanted (vconcat (mapcar (lambda (name) `((name . ,name) (version . 1)))
                                  (append (mapcar #'car nowsync--calls) (mapcar #'car nowsync--handlers)
                                          ;; Not a request: the review shows when the user marked an instance as not
                                          ;; production.  Without it the service refuses such a push.  An older
                                          ;; service does not know it.
                                          ;; The second one: the review says when only the revision of the record has
                                          ;; changed.  Without it that is a conflict.
                                          '("push.not-production" "push.record-moved"))))))
    (nowsync--ask
     peer "session.hello" `((major . 1) (minor . 1) (clientId . ,(format "emacs-%d" (emacs-pid))) (kind . "emacs") (wanted . ,wanted)) 20
     (lambda (err hello)
       (when (eq link nowsync--link)
         (let ((enabled (cl-loop for x in (alist-get 'enabled hello) when (eql (alist-get 'version x) 1) collect (alist-get 'name x)))
               (outcome (alist-get 'outcome err)))
           (cond
            ((equal outcome "incompatible_major") (nowsync--fail (nowsync--explain err)))
            ;; A service from before this client does not know the kind.
            ((member outcome '("invalid_params" "invalid_request"))
             (nowsync--fail "this version of nowsync does not know Emacs. Update nowsync, run nowsync stop, then nowsync-start"))
            ;; The program says why on stderr and ends.
            ((equal outcome "internal_error") (run-at-time 2 nil (lambda () (when (eq link nowsync--link) (nowsync--lost link)))))
            (err (nowsync--lost link))
            ((or (not (eql (alist-get 'major hello) 1)) (cl-set-difference needed enabled :test #'equal))
             (nowsync--fail "nowsync.el and the nowsync service have different versions. Update both, then run nowsync stop and nowsync-start"))
            (t
             (setf (nowsync--link-enabled link) enabled)
             (nowsync--ask
              peer "editor.register" '((surface . "emacs") (actions . ["open" "state"])) 10
              (lambda (problem result)
                (when (eq link nowsync--link)
                  (if problem
                      (progn (setf (nowsync--link-reason link) (nowsync--explain problem)) (nowsync--lost link))
                    (setf (nowsync--link-since link) (float-time))
                    (setq nowsync--root (file-name-as-directory (expand-file-name (alist-get 'workspaceRoot result)))
                          nowsync--protocol (format "%s.%s" (alist-get 'major hello) (alist-get 'minor hello)))
                    (nowsync--ignore-local-variables nowsync--root)
                    (nowsync--set 'connected)
                    (mapc #'nowsync--resolve (buffer-list))))))))))))))

(defun nowsync--connect ()
  "Start the child and greet it."
  (nowsync--drop)
  (if (not (nowsync--program))
      (nowsync--fail (format "the program %s was not found. Install nowsync, or set nowsync-command to its full path" (car nowsync-command)))
    (let ((link (make-nowsync--link :errors (generate-new-buffer " *nowsync errors*" t))))
      (condition-case err
          (progn
            (setf (nowsync--link-process link)
                  (nowsync--spawn '("connect")
                                  (lambda (chunk) (when (eq link nowsync--link) (nowsync--feed (nowsync--link-peer link) chunk)))
                                  (lambda (_) (when (eq link nowsync--link) (nowsync--lost link)))
                                  (nowsync--link-errors link)))
            (setf (nowsync--link-peer link)
                  (make-nowsync--peer :handlers nowsync--handlers
                                      :write (lambda (text)
                                               (when (process-live-p (nowsync--link-process link))
                                                 (process-send-string (nowsync--link-process link) text)))))
            (setq nowsync--link link)
            (nowsync--set 'connecting)
            (nowsync--greet link))
        (error (nowsync--fail (concat "cannot start nowsync: " (error-message-string err))))))))

(defun nowsync--ready (done)
  "Call DONE with nil once there is a connection, or with an error.
Connect first if it was lost, but not after the user has stopped it."
  (pcase nowsync--state
    ('connected (funcall done nil))
    ('stopped (funcall done '((outcome . "not_connected"))))
    (_ (push done nowsync--callers) (nowsync-start))))

(defun nowsync--request (method params done)
  "Send METHOD with PARAMS when there is a connection.
Call DONE with an error and a result once."
  (nowsync--ready
   (lambda (err)
     (cond (err (funcall done err nil))
           ((not (member method (nowsync--link-enabled nowsync--link))) (funcall done '((outcome . "unsupported")) nil))
           (t (nowsync--ask (nowsync--link-peer nowsync--link) method params (cdr (assoc method nowsync--calls)) done))))))

(defun nowsync--call (method params)
  "Request METHOD with PARAMS and return the result, or signal why there is none.
Meanwhile Emacs still answers the service.  Quitting stops the wait."
  (let (finished err result)
    (nowsync--request method params (lambda (e r) (setq finished t err e result r)))
    (while (not finished) (accept-process-output nil 0.1))
    (when err (user-error "NowSync: %s" (nowsync--explain err)))
    result))


;;;; Files

(defvar-local nowsync--record nil "The record of this file, as the service described it.")
(defvar-local nowsync--file-state nil "Whether the saved file is synced or modified.")
(put 'nowsync--record 'permanent-local t)
(put 'nowsync--file-state 'permanent-local t)

(defun nowsync--key (path)
  "Return PATH in a form that is the same for each name of one file."
  (let ((real (file-truename path)))
    (if (memq system-type '(windows-nt darwin)) (downcase real) real)))

(defun nowsync--native (path)
  "Return the real PATH as the service writes it."
  (let ((real (file-truename path)))
    (if (eq system-type 'windows-nt) (subst-char-in-string ?/ ?\\ real) real)))

(defun nowsync--local-file (buffer)
  "Return the file that BUFFER visits on this computer."
  (when-let* ((file (buffer-local-value 'buffer-file-name buffer))) (unless (file-remote-p file) file)))

(defun nowsync--buffers (path)
  "Return the buffers that visit PATH, those with unsaved edits first."
  (let ((key (nowsync--key path)) edited others)
    (dolist (buffer (buffer-list))
      (when-let* ((file (nowsync--local-file buffer)))
        (when (equal (nowsync--key file) key) (if (buffer-modified-p buffer) (push buffer edited) (push buffer others)))))
    (append edited others)))

(defun nowsync--ignore-local-variables (root)
  "Make Emacs ignore the variables that files below ROOT want to set.
A script is text from the instance.  It must not set or evaluate anything here."
  (dolist (folder (delete-dups (list (expand-file-name root) (file-truename root))))
    (cl-pushnew (concat "\\`" (regexp-quote (file-name-as-directory folder))) inhibit-local-variables-regexps :test #'equal)))

(defun nowsync--configured-root ()
  "Return the workspace folder of the settings.
Files can be opened before the service names it."
  (let* ((base (cond ((getenv "NOWSYNC_ROOT"))
                     ((eq system-type 'windows-nt) (expand-file-name "NowSync" (getenv "APPDATA")))
                     ((eq system-type 'darwin) (expand-file-name "~/Library/Application Support/NowSync"))
                     (t (expand-file-name "nowsync" (or (getenv "XDG_CONFIG_HOME") "~/.config")))))
         (file (expand-file-name "config.json" base))
         (chosen (ignore-errors (alist-get 'workspace (with-temp-buffer (insert-file-contents-literally file) (nowsync--parse (buffer-string)))))))
    (file-name-as-directory (cond ((stringp chosen) chosen)
                                  ((getenv "NOWSYNC_ROOT") (expand-file-name "workspace" base))
                                  (t (expand-file-name "~/NowSync"))))))

(defun nowsync--coding (path)
  "Return the coding system that keeps every byte of the file PATH.
Emacs looks only at the first lines to choose the line ending."
  (with-temp-buffer
    (set-buffer-multibyte nil)
    (insert-file-contents-literally path)
    (let ((lines (count-matches "\n" (point-min) (point-max))))
      (if (and (> lines 0) (= lines (count-matches "\r\n" (point-min) (point-max)))) 'utf-8-dos 'utf-8-unix))))

(defun nowsync--same-coding (_from _to coding &rest _)
  "Return CODING.  A coding cookie in the script does not choose the encoding."
  coding)

(defun nowsync--exact ()
  "Make sure that saving this buffer changes only what the user has changed."
  (setq-local require-final-newline nil
              mode-require-final-newline nil
              ;; Other files in the workspace would look like scripts.
              make-backup-files nil
              create-lockfiles nil
              select-safe-coding-system-function #'nowsync--same-coding))

(defvar-local nowsync--file-coding nil "How this file is written.")
(put 'nowsync--file-coding 'permanent-local t)

(defun nowsync--before-save ()
  "Undo settings that would change the bytes of the file."
  (nowsync--exact)
  (setq buffer-file-coding-system nowsync--file-coding buffer-file-format nil))

(define-minor-mode nowsync-file-mode
  "Mode of files that belong to a ServiceNow record.  NowSync turns it on."
  :interactive nil
  (if nowsync-file-mode
      (progn
        (nowsync--exact)
        (add-hook 'before-save-hook #'nowsync--before-save 90 t)
        (add-hook 'after-save-hook #'nowsync--check nil t)
        (add-hook 'after-revert-hook #'nowsync--reverted nil t))
    (remove-hook 'before-save-hook #'nowsync--before-save t)
    (remove-hook 'after-save-hook #'nowsync--check t)
    (remove-hook 'after-revert-hook #'nowsync--reverted t)))
(put 'nowsync-file-mode 'permanent-local t)
(dolist (function '(nowsync--before-save nowsync--check nowsync--reverted)) (put function 'permanent-local-hook t))

(defun nowsync--mode-line ()
  "Return the state of this file for the mode line."
  (when nowsync--record
    (concat " NowSync " (if (buffer-modified-p) "unsaved" (or nowsync--file-state "?"))
            (unless (eq nowsync--state 'connected) " (offline)") " ")))

(defun nowsync--reload (buffer)
  "Show the text on disk in BUFFER, unless it has edits.
Return whether that worked."
  (with-current-buffer buffer
    (unless (buffer-modified-p)
      (let ((places (mapcar (lambda (window) (list window (window-point window) (window-start window))) (get-buffer-window-list nil nil t)))
            (place (point)))
        (condition-case nil
            (let ((coding-system-for-read (nowsync--coding buffer-file-name)) (format-alist nil) (inhibit-interaction t)
                  (after-revert-hook nil) (revert-buffer-function #'revert-buffer--default))
              (revert-buffer t t t)
              (setq nowsync--file-coding coding-system-for-read)
              (goto-char (min place (point-max)))
              (pcase-dolist (`(,window ,point ,start) places)
                (when (window-live-p window)
                  (set-window-start window (min start (point-max)) t)
                  (set-window-point window (min point (point-max)))))
              t)
          (error nil))))))

(defun nowsync--adopt (record state)
  "Remember that this buffer belongs to RECORD and is in STATE.
Read the file again if Emacs has read it in a way that would change its bytes."
  (let ((coding (nowsync--coding buffer-file-name)))
    (if (and (or buffer-file-format (not (eq (coding-system-change-eol-conversion buffer-file-coding-system nil)
                                             (coding-system-change-eol-conversion coding nil)))
                 (not (eql (coding-system-eol-type buffer-file-coding-system) (coding-system-eol-type coding))))
             (not (nowsync--reload (current-buffer))))
        (nowsync--warn (concat (buffer-name) " was read in another encoding and has edits. Copy them, then run revert-buffer"))
      (setq nowsync--file-coding coding nowsync--record record nowsync--file-state state)
      (nowsync-file-mode 1)
      (force-mode-line-update)
      (when (equal state "modified") (nowsync--warn (concat (alist-get 'name record) " has local changes. Run nowsync-diff"))))))

(defun nowsync--resolve (buffer)
  "Find out which record the file in BUFFER belongs to."
  (when-let* ((nowsync--root) ((eq nowsync--state 'connected))
              (file (nowsync--local-file buffer))
              ((file-exists-p file))
              ((string-prefix-p (nowsync--key nowsync--root) (nowsync--key file))))
    (nowsync--request "workspace.resolve" `((path . ,(nowsync--native file)))
                      (lambda (err record)
                        (when (and (not err) (buffer-live-p buffer) (equal (nowsync--local-file buffer) file))
                          (with-current-buffer buffer (nowsync--adopt record (alist-get 'state record))))))))

(defun nowsync--check (&optional buffer)
  "Look up again how the file in BUFFER differs from its base."
  (let ((buffer (or buffer (current-buffer))))
    (when (and (buffer-live-p buffer) (buffer-local-value 'nowsync--record buffer))
      (with-current-buffer buffer (setq nowsync--file-state "saved locally"))
      (nowsync--resolve buffer))))

(defun nowsync--reverted () "Keep the bytes exact after the user or a timer has read the file again." (nowsync--resolve (current-buffer)))
(defun nowsync--found () "Look at a file that was just opened." (nowsync--resolve (current-buffer)))

(defun nowsync--renamed ()
  "Forget the record of a buffer that now visits another file."
  (when (and nowsync--record buffer-file-name
             (not (equal (nowsync--key buffer-file-name) (nowsync--key (alist-get 'path nowsync--record)))))
    (setq nowsync--record nil nowsync--file-state nil)
    (nowsync-file-mode -1)))

(defun nowsync--visit (path)
  "Return a buffer with the file PATH."
  (let ((buffer (car (nowsync--buffers path))))
    (cond
     ((not buffer)
      (let ((coding-system-for-read (nowsync--coding path)) (format-alist nil) (inhibit-interaction t))
        (nowsync--ignore-local-variables (file-name-directory path))
        (find-file-noselect path t)))
     (t (unless (or (buffer-modified-p buffer) (verify-visited-file-modtime buffer)) (nowsync--reload buffer))
        buffer))))

(defun nowsync--frame ()
  "Return a frame that the user can see.  A daemon may have to make one."
  (let ((visible (lambda (frame) (and (not (equal (terminal-name (frame-terminal frame)) "initial_terminal")) (not (frame-parent frame))))))
    (cond ((or noninteractive (funcall visible (selected-frame))) (selected-frame))
          ((cl-find-if visible (frame-list)))
          (t (make-frame-on-display (or (and (featurep 'pgtk) (getenv "WAYLAND_DISPLAY")) (getenv "DISPLAY") (if (eq system-type 'windows-nt) "w32" "")))))))

(defun nowsync--display (buffer)
  "Show BUFFER.  Leave the cursor in the minibuffer if the user is typing there."
  (let ((frame (nowsync--frame)))
    (if (active-minibuffer-window)
        (with-selected-window (or (minibuffer-selected-window) (get-largest-window)) (switch-to-buffer buffer t t))
      (unless (eq frame (selected-frame)) (select-frame frame))
      (pop-to-buffer buffer '((display-buffer-reuse-window display-buffer-same-window display-buffer-use-some-window) (reusable-frames . visible)))
      (when (display-graphic-p) (select-frame-set-input-focus (selected-frame))))))

(defconst nowsync--handlers
  `(("editor.state"
     ((path . string))
     . ,(lambda (params reply)
          (let ((buffer (car (nowsync--buffers (alist-get 'path params)))))
            (funcall reply `((open . ,(if buffer t :false)) (unsaved . ,(if (and buffer (buffer-modified-p buffer)) t :false)))))))
    ("editor.open"
     ((openId . string) (handle . string) (path . string) (origin . string) (table . string) (recordId . string)
      (field . string) (name . string) (revision . string) (localChanges . boolean) (production . boolean))
     . ,(lambda (params reply)
          (let ((shown (condition-case nil
                           (let ((buffer (nowsync--visit (alist-get 'path params))))
                             (nowsync--display buffer)
                             (with-current-buffer buffer
                               (nowsync--adopt params (if (eq (alist-get 'localChanges params) t) "modified" "synced")))
                             t)
                         (error :false))))
            (funcall reply `((opened . ,shown)))))))
  "What the service may ask: names, types of the parameters and functions.")

(defun nowsync--for-file (method done)
  "Request METHOD for this file and call DONE with the buffer and the result."
  (let ((buffer (current-buffer)) (file (nowsync--local-file (current-buffer))))
    (unless file (user-error "NowSync: open a script of the workspace first"))
    (nowsync--request method `((path . ,(nowsync--native file)))
                      (lambda (err result)
                        (when (and (buffer-live-p buffer) (equal (nowsync--local-file buffer) file))
                          (if err (nowsync--warn (nowsync--explain err)) (funcall done buffer result)))))))

(defun nowsync--written (paths)
  "Show the new texts of PATHS, which the service has written.
Return how many buffers kept another text."
  (let ((kept 0))
    (dolist (path paths kept)
      (dolist (buffer (nowsync--buffers path))
        (if (nowsync--reload buffer)
            (nowsync--resolve buffer)
          (cl-incf kept)
          (nowsync--warn (concat (buffer-name buffer) ": unsaved changes were kept. Run nowsync-diff there")))))))


;;;; Comparing texts.  Not every system has a diff program.

(defun nowsync--lines (text)
  "Split TEXT into lines, with a mark if the last line is not ended."
  (let ((lines (split-string text "\n")))
    (if (equal (car (last lines)) "") (butlast lines)
      (append (butlast lines) (list (concat (car (last lines)) "\n\\ No newline at end of file"))))))

(defun nowsync--compare (old new)
  "Return the lines of OLD and NEW, two lists, as a list of (SIGN . LINE)."
  (let (head tail middle)
    (while (and old new (equal (car old) (car new))) (push (cons ?\s (pop old)) head) (pop new))
    (setq old (reverse old) new (reverse new))
    (while (and old new (equal (car old) (car new))) (push (cons ?\s (pop old)) tail) (pop new))
    (let* ((a (vconcat (reverse old))) (b (vconcat (reverse new))) (n (length a)) (m (length b)) (i 0) (j 0))
      (if (> (* n m) 4000000)           ; Too long to compare here: one large change.
          (setq middle (append (mapcar (lambda (line) (cons ?- line)) a) (mapcar (lambda (line) (cons ?+ line)) b)))
        (let ((size (make-vector (* (1+ n) (1+ m)) 0)) (width (1+ m)))
          (cl-loop for x from (1- n) downto 0 do
                   (cl-loop for y from (1- m) downto 0 do
                            (aset size (+ (* x width) y)
                                  (if (equal (aref a x) (aref b y)) (1+ (aref size (+ (* (1+ x) width) y 1)))
                                    (max (aref size (+ (* (1+ x) width) y)) (aref size (+ (* x width) y 1)))))))
          (while (or (< i n) (< j m))
            (cond ((and (< i n) (< j m) (equal (aref a i) (aref b j))) (push (cons ?\s (aref a i)) middle) (cl-incf i) (cl-incf j))
                  ((or (= j m) (and (< i n) (>= (aref size (+ (* (1+ i) width) j)) (aref size (+ (* i width) j 1)))))
                   (push (cons ?- (aref a i)) middle) (cl-incf i))
                  (t (push (cons ?+ (aref b j)) middle) (cl-incf j))))
          (setq middle (nreverse middle)))))
    (append (nreverse head) middle tail)))

(defun nowsync--insert-diff (old new)
  "Insert the differences from OLD to NEW with three lines around them."
  (let* ((crlf (lambda (text) (and (string-search "\r\n" text) (not (string-match-p "\\(\\`\\|[^\r]\\)\n" text)))))
         (dos (and (funcall crlf old) (funcall crlf new)))
         (rows (vconcat (nowsync--compare (nowsync--lines (if dos (string-replace "\r\n" "\n" old) old))
                                          (nowsync--lines (if dos (string-replace "\r\n" "\n" new) new)))))
         (near (make-bool-vector (length rows) nil)) (a 1) (b 1) (open nil))
    (dotimes (i (length rows))
      (unless (eq (car (aref rows i)) ?\s)
        (cl-loop for k from (max 0 (- i 3)) to (min (1- (length rows)) (+ i 3)) do (aset near k t))))
    (if (equal old new) (insert "  No differences\n")
      (dotimes (i (length rows))
        (pcase-let ((`(,sign . ,line) (aref rows i)))
          (when (aref near i)
            (unless open (insert (propertize (format "@@ line %d, now %d @@\n" a b) 'face 'diff-hunk-header)))
            (insert (propertize (concat (char-to-string sign) line "\n") 'face (pcase sign (?- 'diff-removed) (?+ 'diff-added) (_ 'diff-context)))))
          (setq open (aref near i))
          (unless (eq sign ?+) (cl-incf a))
          (unless (eq sign ?-) (cl-incf b)))))))


;;;; Pages

(defvar-local nowsync--enter nil "What RET does on this page.")
(defvar-local nowsync--page-keys nil "Alist of other keys of this page and functions.")

(defvar nowsync-page-mode-map
  (let ((map (make-sparse-keymap)))
    (set-keymap-parent map special-mode-map)
    (define-key map (kbd "RET") #'nowsync-page-enter)
    (define-key map (kbd "C-c C-c") #'nowsync-page-enter)
    (define-key map (kbd "C-c C-k") #'nowsync-page-close)
    (define-key map "q" #'nowsync-page-close)
    (define-key map "c" #'nowsync-page-key)
    (define-key map "e" #'nowsync-page-key)
    (define-key map "g" #'nowsync-page-key)
    (define-key map "n" #'next-line)
    (define-key map "p" #'previous-line)
    (define-key map "j" #'next-line)
    (define-key map "k" #'previous-line)
    map))

(define-derived-mode nowsync-page-mode special-mode "NowSync"
  "Mode of the pages of NowSync."
  ;; Show characters in the order in which they are stored, so that none can hide a change.
  (setq-local bidi-display-reordering nil truncate-lines t))

(defun nowsync-page-enter ()
  "Do what this page offers."
  (interactive nil nowsync-page-mode)
  (if nowsync--enter (funcall nowsync--enter) (user-error "NowSync: nothing to do here")))

(defun nowsync-page-key ()
  "Do what this page offers for the key that was pressed."
  (interactive nil nowsync-page-mode)
  (let ((run (alist-get (this-command-keys) nowsync--page-keys nil nil #'equal)))
    (if run (funcall run) (user-error "NowSync: this key does nothing here"))))

(defun nowsync-page-close ()
  "Close this page.  An open review is cancelled."
  (interactive nil nowsync-page-mode)
  (quit-window t))

(defun nowsync--fill (buffer insert)
  "Replace the text of BUFFER by calling INSERT."
  (with-current-buffer buffer
    (let ((inhibit-read-only t) (line (line-number-at-pos)))
      (erase-buffer)
      (funcall insert)
      (goto-char (point-min))
      (forward-line (1- line)))))

(defun nowsync--page (name insert &optional enter keys)
  "Show a page called NAME with the text that INSERT inserts.
RET calls ENTER, and KEYS is an alist of other keys.  Return the buffer."
  (when-let* ((old (get-buffer (format "*NowSync %s*" name)))) (kill-buffer old))
  (let ((buffer (get-buffer-create (format "*NowSync %s*" name))))
    (with-current-buffer buffer
      (nowsync-page-mode)
      (setq nowsync--enter enter nowsync--page-keys keys))
    (nowsync--fill buffer insert)
    (with-current-buffer buffer (goto-char (point-min)))
    (if (active-minibuffer-window) (display-buffer buffer) (pop-to-buffer buffer))
    buffer))

(defun nowsync--heading (text) "Insert TEXT as a heading." (insert "\n" (propertize text 'face 'bold) "\n"))

(defun nowsync--named (thing)
  "Describe THING, a user, scope or update set."
  (if thing (format "%s (%s)" (alist-get 'name thing) (alist-get 'id thing)) "unknown"))


;;;; Results of pushes.  Only full proof is called verified, and whatever this
;;;; version does not know is unknown.

(defun nowsync--describe (job)
  "Say what is known about JOB."
  (let-alist job
    (let ((set (if .updateSet (concat "the update set " (alist-get 'name .updateSet)) "the update set")))
      (string-join
       (cons
        (cond
         ((and (equal .state "verified") (equal .value "matched") (equal .capture "proven"))
          (format "verified: the instance has the text%s, and %s has captured it" (if .revision (concat " as revision " .revision) "") set))
         ((equal .state "saved") (concat "saved on the instance, capture not proven: it may be missing in " set))
         ((and (equal .state "rejected") (or (member "not_sent" .problems) (member "update_rejected" .problems))) "rejected: the update was not sent")
         ((equal .state "abandoned") "abandoned: you gave up this push, and its text may be on the instance")
         ((equal .state "rejected")
          (concat "rejected: " (if (equal .value "not_saved") "the instance still has the old text" "the text was not saved")))
         ((and (equal .state "conflict") .value) "conflict: the update was sent, but the instance has other text now")
         ((member .state '("conflict" "held")) (concat .state ": the update was not sent"))
         ((member .state '("staged" "checking" "awaiting_approval" "ready"))
          (concat (string-replace "_" " " .state) ": the update was not sent yet"))
         ((equal .state "discarded") "discarded")
         ((member .state '("dispatching" "verifying")) "unknown yet: the service is still sending or checking the update")
         ((and (equal .state "unknown") (equal .value "matched")) "unknown: the instance has the text, but its capture could not be checked")
         (t "unknown: the update may or may not have reached the instance"))
        (mapcar (lambda (problem) (nowsync--explain `((outcome . ,problem)))) .problems))
       ". "))))

(defun nowsync--tell (job)
  "Tell the user the result of JOB."
  (let ((text (nowsync--describe job)))
    (cond ((string-prefix-p "verified" text) (nowsync--say text))
          ((string-prefix-p "unknown" text) (nowsync--warn (concat text ". Do not push it again before nowsync-queue shows a result")))
          (t (nowsync--warn text)))))


;;;; Push: stage the saved text, review it, and commit after a yes.  No hook
;;;; calls any of this, so saving can never push.

(cl-defstruct nowsync--review buffer job approval waiting origin page sent)
(defvar nowsync--active nil "The push under way, from staging to its result.")

(defun nowsync--cancel (review)
  "End REVIEW, which was not sent.  The text stays in the file."
  (when (and (eq nowsync--active review) (not (nowsync--review-sent review)))
    (setq nowsync--active nil)
    (when (buffer-live-p (nowsync--review-page review))
      (if-let* ((window (get-buffer-window (nowsync--review-page review) t))) (quit-window t window) (kill-buffer (nowsync--review-page review))))
    ;; Without an answer the approval still expires, and nothing can use it.
    (when (nowsync--review-waiting review)
      (nowsync--request "edit.cancel" `((jobId . ,(nowsync--review-job review))) #'ignore))))

(defun nowsync--commit (review)
  "Send REVIEW, once."
  (if (not (eq nowsync--state 'connected))
      ;; A request would wait and be sent after a reconnect.
      (progn (nowsync--cancel review) (nowsync--warn (concat (nowsync--explain '((outcome . "not_connected"))) ". Nothing was pushed")))
    (setf (nowsync--review-sent review) t)
    (let ((page (nowsync--review-page review)))
      (if-let* ((window (get-buffer-window page t))) (quit-window t window) (kill-buffer page)))
    (nowsync--say "pushing…")
    (nowsync--request
     "edit.commit" `((jobId . ,(nowsync--review-job review)) (reviewId . ,(nowsync--review-approval review)))
     (lambda (err job)
       (setq nowsync--active nil)
       (cond
        ((not err)
         (nowsync--tell job)
         (when (equal (alist-get 'state job) "verified") (nowsync--check (nowsync--review-buffer review))))
        ;; The service answers with these before it sends anything to the instance.
        ((member (alist-get 'outcome err) '("approval_expired" "busy" "invalid_params" "job_not_found" "unsupported" "wrong_state"))
         (nowsync--warn (concat (nowsync--explain err) ". Nothing was pushed"))
         (nowsync--request "edit.cancel" `((jobId . ,(nowsync--review-job review))) #'ignore))
        ;; The answer is lost, not the update. Sending it again could overwrite another edit.
        (t (nowsync--tell '((state . "unknown")))))))))

(defun nowsync--decide (review)
  "Ask whether to send REVIEW."
  (let ((yes (yes-or-no-p (format "Push this text to %s? " (nowsync--review-origin review)))))
    (cond ((or (not (eq nowsync--active review)) (nowsync--review-sent review)) (nowsync--warn "this review has ended. Nothing was pushed"))
          (yes (nowsync--commit review))
          (t (nowsync--cancel review) (nowsync--say "push cancelled. The text stays in the file")))))

(defun nowsync--moved (moved now)
  "Say that only the revision of the record has changed, up to NOW.
MOVED is that part of the review.  The instance names only the last change."
  (let-alist moved
    (concat (format "The record changed: revision %s, now %s. This field on the instance matches your base exactly." .fromRevision now)
            (when (or .updatedBy .updatedOn)
              (concat " Last change" (when .updatedBy (concat " by " .updatedBy)) (when .updatedOn (concat " on " .updatedOn " UTC")) ".")))))

(defun nowsync--show-review (review result)
  "Show RESULT, the answer to edit.review, for REVIEW."
  (let-alist result
    (let* ((production (not (eq .production :false)))
           ;; Anything but a date is no statement of the user.
           (marked (and production (stringp .notProductionSince)
                        (string-match-p "\\`[0-9]\\{4\\}-[0-9]\\{2\\}-[0-9]\\{2\\}\\'" .notProductionSince) .notProductionSince))
           (reasons (append .preconditions (when (and production (not marked) (not (member "production" .preconditions))) '("production"))))
           (waiting (equal .job.state "awaiting_approval"))
           (allowed (and waiting .reviewId (not reasons))))
      (setf (nowsync--review-waiting review) waiting
            (nowsync--review-approval review) .reviewId
            (nowsync--review-origin review) .job.origin
            (nowsync--review-page review)
            (nowsync--page
             "push"
             (lambda ()
               (insert (propertize (format "Push %s to %s" (or .job.name .job.recordId) .job.origin) 'face 'bold) "\n\n"
                       (format "Field       %s/%s.%s\n" .job.table .job.recordId .job.field)
                       "User        " (nowsync--named .user) "\n"
                       "Scope       " (nowsync--named .scope) "\n"
                       "Update set  " (nowsync--named .updateSet) (if .updateSet (concat ", " .updateSet.state) "") "\n"
                       "Instance    revision " .remoteRevision "\n\n")
               (when .recordMoved (insert (nowsync--moved .recordMoved .remoteRevision) "\n\n"))
               (when marked
                 (insert "NowSync treats this instance as production. You marked it as not production on " marked ".\n\n"))
               (if allowed (insert "Press RET to decide. q closes this review and cancels it.\n")
                 (insert (propertize "This push is blocked. Nothing was sent.\n" 'face 'nowsync-warning))
                 (dolist (reason reasons) (insert "- " (nowsync--explain `((outcome . ,reason))) "\n")))
               (nowsync--heading "Changes from the instance to your saved file")
               (nowsync--insert-diff .remote .local))
             (when allowed (lambda () (nowsync--decide review)))))
      (with-current-buffer (nowsync--review-page review)
        (add-hook 'kill-buffer-hook (lambda () (nowsync--cancel review)) nil t)))))

;;;###autoload
(defun nowsync-push ()
  "Review the saved text of this file, then send it once after a yes."
  (interactive)
  (when (buffer-modified-p) (user-error "NowSync: save the file first. Only saved text is pushed"))
  (nowsync--for-file
   "workspace.resolve"
   (lambda (buffer record)
     (let ((failed (lambda (err) (nowsync--warn (concat (nowsync--explain err) ". Nothing was pushed"))))
           (origin (alist-get 'origin record)))
       (if (equal (alist-get 'state record) "synced")
           (nowsync--say "nothing to push: the file is the same as its base")
         (nowsync--request
          "push.status" `((origin . ,origin))
          (lambda (err status)
            (cond
             (err (funcall failed err))
             ((not (eq (alist-get 'enabled status) t))
              (nowsync--warn (concat "push is off for this instance. To allow it run nowsync push enable " origin)))
             (nowsync--active (nowsync--warn "another push is not finished. Close its review first"))
             (t
              (let ((review (make-nowsync--review :buffer buffer)))
                (setq nowsync--active review)
                (nowsync--request
                 "edit.stage" `((path . ,(alist-get 'path record)) (intent . "explicit") (operationId . ,(nowsync--operation)))
                 (lambda (err job)
                   (if err (progn (setq nowsync--active nil) (funcall failed err))
                     ;; A review that fails or gets lost can still be waiting in the service.
                     (setf (nowsync--review-job review) (alist-get 'jobId job) (nowsync--review-waiting review) t)
                     (nowsync--request
                      "edit.review" `((jobId . ,(alist-get 'jobId job)))
                      (lambda (err result)
                        (if err (progn (nowsync--cancel review) (funcall failed err))
                          (condition-case nil (nowsync--show-review review result)
                            (error (nowsync--cancel review)
                                   (nowsync--warn "cannot show the review. Nothing was pushed")))))))))))))))))))

(defun nowsync--operation ()
  "Return an ID that is never the same again."
  (secure-hash 'sha256 (format "%s %s %s %s" (emacs-pid) (float-time) (random t) (secure-hash 'sha256 'iv-auto 32))))


;;;; Other commands

;;;###autoload
(defun nowsync-diff ()
  "Compare the saved file with its base and with the instance."
  (interactive)
  (nowsync--for-file "field.diff" #'nowsync--show-diff))

(defun nowsync--show-diff (buffer result)
  "Show RESULT, the texts of the file in BUFFER, which can be nil."
  (let-alist result
    (nowsync--page
     "diff"
     (lambda ()
       (insert (format "Your file is based on revision %s. The instance has revision %s.\n" .revision .remoteRevision)
               (if buffer "Press e to compare your file with the instance in Ediff.\n" ""))
       (nowsync--heading "Your changes (base to saved file)")
       (nowsync--insert-diff .base .local)
       (nowsync--heading "Changes on the instance (base to instance)")
       (nowsync--insert-diff .base .remote))
     nil
     (when buffer
       `(("e" . ,(lambda ()
                   (let ((remote (nowsync--text-buffer "instance" .remote buffer)))
                     (nowsync-page-close)
                     (ediff-buffers buffer remote)))))))))

(defun nowsync--text-buffer (name text like)
  "Return a read-only buffer called NAME with TEXT.
It has the major mode of the buffer LIKE."
  (let ((buffer (generate-new-buffer (format "*NowSync %s*" name))))
    (with-current-buffer buffer
      (insert (if (string-match-p "\\(\\`\\|[^\r]\\)\n" text) text (string-replace "\r\n" "\n" text)))
      (delay-mode-hooks (funcall (buffer-local-value 'major-mode like)))
      (font-lock-mode 1)
      (set-buffer-modified-p nil)
      (setq buffer-read-only t)
      (goto-char (point-min)))
    buffer))

;;;###autoload
(defun nowsync-refresh ()
  "Read the record again.  Local and unsaved edits are kept."
  (interactive)
  (nowsync--for-file
   "field.refresh"
   (lambda (buffer result)
     (let-alist result
       (cond
        ((buffer-modified-p buffer) (nowsync--warn "unsaved changes were kept. Run nowsync-diff"))
        ((and (member .state '("updated" "created")) (not (nowsync--reload buffer)))
         (nowsync--warn "the file has a new text, but this buffer was kept. Check it before you save"))
        (t (nowsync--resolve buffer)
           (nowsync--say (if .cause (format "your changes were kept (%s). Run nowsync-diff" .cause) .state))))))))

;;;###autoload
(defun nowsync-info ()
  "Show the record of this file."
  (interactive)
  (nowsync--for-file
   "workspace.resolve"
   (lambda (buffer record)
     (with-current-buffer buffer (unless nowsync--record (nowsync--adopt record (alist-get 'state record))))
     (let-alist record
       (nowsync--say (format "%s %s  %s.%s  %s  revision %s  %s" .origin .name .table .field .recordId .revision .state))))))

;;;###autoload
(defun nowsync-conflict ()
  "Choose between your text and that of the instance after both have changed."
  (interactive)
  (when (buffer-modified-p) (user-error "NowSync: save the file first. Only saved text is compared"))
  (nowsync--for-file
   "field.diff"
   (lambda (buffer result)
     (let-alist result
       (if (and (equal .revision .remoteRevision) (equal .base .remote))
           (nowsync--say (nowsync--explain '((outcome . "no_conflict"))))
         (nowsync--page
          "conflict"
          (lambda ()
            (insert (format "The file is based on revision %s. The instance has revision %s.\n" .revision .remoteRevision)
                    "Press RET to decide. q closes this page and changes nothing.\n")
            (nowsync--heading "Your changes (base to saved file)")
            (nowsync--insert-diff .base .local)
            (nowsync--heading "Changes on the instance (base to instance)")
            (nowsync--insert-diff .base .remote))
          (lambda ()
            (let* ((choices '(("Keep local: leave the file as it is, to push it later" . "local")
                              ("Keep remote: replace the file, and save the local text in the history" . "remote")))
                   (keep (cdr (assoc (completing-read "Which text should the file have? " choices nil t) choices))))
              (cond
               ((not keep) (nowsync--say "nothing was changed"))
               ((or (not (buffer-live-p buffer)) (buffer-modified-p buffer))
                (nowsync--warn "the file was closed or has unsaved edits. Save it, then run nowsync-conflict again"))
               (t (nowsync-page-close)
                  (nowsync--settle buffer .path keep .remoteRevision)))))))))))

(defun nowsync--settle (buffer path keep revision)
  "KEEP the local or remote text of PATH, shown in BUFFER, against REVISION."
  (nowsync--request
   "conflict.resolve" `((path . ,path) (keep . ,keep) (remoteRevision . ,revision))
   (lambda (err result)
     (cond
      (err (nowsync--warn (nowsync--explain err)))
      ((equal keep "remote")
       (if (and (buffer-live-p buffer) (not (nowsync--reload buffer)))
           (nowsync--warn "the file has the text of the instance now, but this buffer was kept. Check it before you save")
         (nowsync--check buffer)
         (nowsync--say "took the text of the instance. The local text is in nowsync-history")))
      ((equal (alist-get 'state result) "modified")
       (nowsync--say (format "kept the local text, now based on revision %s. Run nowsync-push to send it" (alist-get 'revision result))))
      (t (nowsync--check buffer) (nowsync--say "the local text is the same as on the instance"))))))

;;;###autoload
(defun nowsync-history ()
  "Pick a saved version of this file and view it."
  (interactive)
  (let* ((file (or (nowsync--local-file (current-buffer)) (user-error "NowSync: open a script of the workspace first")))
         (path (nowsync--native file)) (like (current-buffer))
         (entries (alist-get 'entries (nowsync--call "history.list" `((path . ,path)))))
         (names (mapcar (lambda (entry)
                          (let-alist entry
                            (cons (format "%s, revision %s, %s" .savedAt .revision
                                          (pcase .source ("replaced" "replaced by a push") ("server" "found on the instance") ("local" "local text") (_ .source)))
                                  .id)))
                        entries)))
    (if (not entries) (nowsync--say "this file has no saved versions")
      (let* ((sorted (lambda (string predicate action)
                       (if (eq action 'metadata) '(metadata (display-sort-function . identity)) (complete-with-action action names string predicate))))
             (choice (completing-read "Show which version? " sorted nil t))
             (id (cdr (assoc choice names))))
        (when id
          (pop-to-buffer (nowsync--text-buffer (concat "version " choice)
                                               (alist-get 'text (nowsync--call "history.read" `((path . ,path) (id . ,id)))) like)))))))

;;;###autoload
(defun nowsync-report ()
  "List the records in the current update set of the instance of this file."
  (interactive)
  (nowsync--for-file
   "workspace.resolve"
   (lambda (_ record)
     (nowsync--say "reading the update set. A large one takes a while")
     (nowsync--request
      "report.updates" `((origin . ,(alist-get 'origin record)))
      (lambda (err result)
        (if err (nowsync--warn (if (equal (alist-get 'outcome err) "field_unavailable")
                                   "your account may not read update sets on this instance. This usually needs an administrator role"
                                 (nowsync--explain err)))
          (let-alist result
            (nowsync--page
             "report"
             (lambda ()
               (insert "Instance    " .origin "\nUser        " (nowsync--named .user)
                       "\nUpdate set  " (nowsync--named .updateSet) ", " .updateSet.state "\n\n"
                       (format "%d record%s\n" (length .records) (if (= (length .records) 1) "" "s")))
               (dolist (x .records) (insert (format "    %s  %s  %s\n" (alist-get 'table x) (alist-get 'recordId x) (or (alist-get 'name x) ""))))
               (when (> .hidden 0) (insert (format "Entries hidden from this user: %d\n" .hidden)))
               (when (> .unnamed 0) (insert (format "Entries that name no single record: %d\n" .unnamed)))))
            (nowsync--say "read the update set"))))))))

;;;###autoload
(defun nowsync-queue ()
  "List the jobs, newest first.  RET checks one with an unknown result."
  (interactive)
  (nowsync--request
   "job.list" nil
   (lambda (err result)
     (let ((jobs (nreverse (alist-get 'jobs result))) page checking draw)
       (setq draw (lambda ()
                    (insert "Press RET on an unknown job to check it on the instance. This only reads.\n")
                    (dolist (job jobs)
                      (let-alist job
                        (insert (propertize (format "\nJob %s: %s\n    %s  %s  %s.%s\n    User %s, scope %s, update set %s\n    Changed %s, from revision %s\n"
                                                    .jobId (nowsync--describe job) .origin (or .name .recordId) .table .field
                                                    (nowsync--named .user) (nowsync--named .scope) (nowsync--named .updateSet) .updatedAt .baseRevision)
                                            'nowsync-job .jobId))))))
       (cond
        (err (nowsync--warn (nowsync--explain err)))
        ((not jobs) (nowsync--say "the queue is empty"))
        (t
         (setq page (nowsync--page
                     "queue" draw
                     (lambda ()
                       (let* ((id (get-text-property (point) 'nowsync-job))
                              (at (cl-position id jobs :key (lambda (job) (alist-get 'jobId job)) :test #'equal)))
                         (cond
                          ((or (not at) (not (equal (alist-get 'state (nth at jobs)) "unknown")))
                           (nowsync--say "only a job with an unknown result can be checked"))
                          ((member id checking))
                          (t (push id checking)
                             (nowsync--request
                              "job.reconcile" `((jobId . ,id))
                              (lambda (err job)
                                (setq checking (delete id checking))
                                (if err (nowsync--warn (nowsync--explain err))
                                  (setf (nth at jobs) job)
                                  (nowsync--tell job)
                                  (when (buffer-live-p page) (nowsync--fill page draw)))))))))))
         (with-current-buffer page (forward-line 2))))))))


;;;; The files of the workspace: instance/scope/table/file

(defun nowsync--files ()
  "Return the paths of the scripts below the workspace, relative to it."
  (unless nowsync--root (user-error "NowSync: %s" (nowsync--explain '((outcome . "not_connected")))))
  (let ((folders '("")))
    (dotimes (_ 3)
      (setq folders (cl-loop for folder in folders append
                             (cl-loop for name in (directory-files (concat nowsync--root folder) nil "\\`[^.]")
                                      for path = (concat folder name)
                                      when (and (file-directory-p (concat nowsync--root path)) (not (file-symlink-p (concat nowsync--root path))))
                                      collect (concat path "/")))))
    (cl-loop for folder in folders append
             ;; Names with a dot in front are temporary files, and those with # or ~ belong to Emacs.
             (cl-loop for name in (directory-files (concat nowsync--root folder) nil "\\`[^.#].*[^~]\\'")
                      when (file-regular-p (concat nowsync--root folder name)) collect (concat folder name)))))

(defun nowsync--open (path)
  "Show the workspace file PATH and find its record."
  (let ((buffer (nowsync--visit path)))
    (nowsync--display buffer)
    (nowsync--resolve buffer)))

;;;###autoload
(defun nowsync-open (path)
  "Open the workspace file PATH, relative to the workspace."
  (interactive (list (completing-read "Script: " (nowsync--files) nil t)))
  (nowsync--open (expand-file-name path nowsync--root)))

(defvar nowsync-explorer-mode-map
  (let ((map (make-sparse-keymap)))
    (set-keymap-parent map tabulated-list-mode-map)
    (define-key map (kbd "RET") #'nowsync-explorer-open)
    (define-key map "d" #'nowsync-explorer-diff)
    (define-key map "r" #'nowsync-explorer-refresh)
    (define-key map "j" #'next-line)
    (define-key map "k" #'previous-line)
    map))

(define-derived-mode nowsync-explorer-mode tabulated-list-mode "NowSync files"
  "List of the scripts in the workspace.
\\<nowsync-explorer-mode-map>\\[nowsync-explorer-open] opens a script and \\[nowsync-explorer-diff] compares it.
\\[nowsync-explorer-refresh] reads it again from the instance.
\\[revert-buffer] reads the folders again."
  (setq tabulated-list-format [("State" 13 t) ("Instance" 14 t) ("Scope" 18 t) ("Table" 20 t) ("Script" 0 t)]
        tabulated-list-padding 1)
  (add-hook 'tabulated-list-revert-hook #'nowsync--list nil t)
  (tabulated-list-init-header))

(defun nowsync--list ()
  "Read the folders and ask for the state of each file, a few at a time."
  (setq tabulated-list-entries
        (mapcar (lambda (path) (list path (vconcat '("…") (split-string path "/")))) (nowsync--files)))
  (nowsync--ask-states (current-buffer) tabulated-list-entries))

(defun nowsync--ask-states (buffer entries)
  "Fill in the states of ENTRIES of the explorer BUFFER."
  (let (next (running 0))
    (setq next (lambda ()
                 (while (and entries (< running 4) (buffer-live-p buffer))
                   (cl-incf running)
                   (nowsync--ask-state buffer (pop entries) (lambda () (cl-decf running) (funcall next))))))
    (funcall next)))

(defun nowsync--ask-state (buffer entry done)
  "Fill in the state of ENTRY of the explorer BUFFER, then call DONE."
  (let ((path (concat nowsync--root (car entry))))
    (nowsync--request
     "workspace.resolve" `((path . ,(nowsync--native path)))
     (lambda (err record)
       (when (buffer-live-p buffer)
         (aset (cadr entry) 0
               (cond ((equal (alist-get 'outcome err) "not_in_workspace") "no record")
                     (err "unknown")
                     ((cl-some #'buffer-modified-p (nowsync--buffers path)) (propertize "unsaved" 'face 'nowsync-warning))
                     ((equal (alist-get 'state record) "modified") (propertize "modified" 'face 'nowsync-warning))
                     (t (alist-get 'state record))))
         (with-current-buffer buffer
           (save-excursion
             (goto-char (point-min))
             (while (not (or (eobp) (equal (tabulated-list-get-id) (car entry)))) (forward-line))
             (unless (eobp) (tabulated-list-set-col 0 (aref (cadr entry) 0) t)))))
       (funcall done)))))

;;;###autoload
(defun nowsync-explorer ()
  "List the scripts in the workspace with their states."
  (interactive)
  (nowsync--ready
   (lambda (err)
     (if err (nowsync--warn (nowsync--explain err))
       (let ((buffer (get-buffer-create "*NowSync files*")))
         (with-current-buffer buffer
           (unless (derived-mode-p 'nowsync-explorer-mode) (nowsync-explorer-mode))
           (nowsync--list)
           (tabulated-list-print t))
         (pop-to-buffer buffer))))))

(defun nowsync--explorer-path ()
  "Return the path of the file on this line."
  (concat nowsync--root (or (tabulated-list-get-id) (user-error "NowSync: no script on this line"))))

(defun nowsync-explorer-open ()
  "Open the script on this line."
  (interactive nil nowsync-explorer-mode)
  (nowsync--open (nowsync--explorer-path)))

(defun nowsync-explorer-diff ()
  "Compare the script on this line."
  (interactive nil nowsync-explorer-mode)
  (nowsync--request "field.diff" `((path . ,(nowsync--native (nowsync--explorer-path))))
                    (lambda (err result) (if err (nowsync--warn (nowsync--explain err)) (nowsync--show-diff nil result)))))

(defun nowsync-explorer-refresh ()
  "Read the script on this line again from the instance.  Edits are kept."
  (interactive nil nowsync-explorer-mode)
  (let* ((buffer (current-buffer)) (path (nowsync--explorer-path)) (name (file-name-nondirectory path))
         (entry (assoc (tabulated-list-get-id) tabulated-list-entries)))
    (nowsync--request
     "field.refresh" `((path . ,(nowsync--native path)))
     (lambda (err result)
       (let ((state (alist-get 'state result)))
         (cond (err (nowsync--warn (concat name ": " (nowsync--explain err))))
               ((equal state "local_changes") (nowsync--warn (concat name ": your changes were kept. Press d to compare")))
               (t (unless (equal state "unchanged") (nowsync--written (list path)))
                  (nowsync--say (concat name ": " state))))
         (nowsync--ask-state buffer entry #'ignore))))))


;;;; Pull a scope

(defvar nowsync--pull nil "The process of the last pull.")

(defun nowsync--pull-rows (report)
  "Return the lines of REPORT as a list of (RESULT TEXT PATH)."
  (append
   (mapcar (lambda (x)
             (let-alist x
               (list "failed" (format "%s  %s" .table (if (equal .access "hidden") "the instance does not show every record" (nowsync--explain x))))))
           (alist-get 'problems report))
   (mapcar (lambda (x)
             (let-alist x
               (let ((result (cond ((and (equal .result "opened") (equal .state "local_changes")) "kept")
                                   ((member .result '("opened" "kept" "failed" "cancelled")) .result)
                                   (t "failed"))))
                 (list result (format "%s.%s  %s (%s)  %s" .table .field (or .name "") .recordId (or .reason .state ""))
                       (and (member result '("opened" "kept")) .path)))))
           (alist-get 'fields report))
   (mapcar (lambda (x) (list "skipped" (format "%s  %d records" (alist-get 'table x) (alist-get 'count x)))) (alist-get 'skipped report))))

;;;###autoload
(defun nowsync-pull (origin scope)
  "Read every supported script of SCOPE on the instance ORIGIN into the workspace."
  (interactive
   (list (completing-read "Instance: "
                          (and nowsync--root (mapcar (lambda (name) (format "https://%s.service-now.com" name))
                                                     (directory-files nowsync--root nil "\\`[a-z0-9][a-z0-9-]*\\'")))
                          nil nil "https://")
         (read-string "Scope (technical name, or global): ")))
  (when (process-live-p nowsync--pull) (user-error "NowSync: a pull is already running"))
  (unless (and (string-match-p "\\`[[:alnum:].:/-]+\\'" origin) (string-match-p "\\`[[:alpha:]][[:alnum:]_]*\\'" scope) (not (string-prefix-p "-" origin)))
    (user-error "NowSync: use an address such as https://acmedev.service-now.com and a scope such as x_acme_app"))
  (let* ((errors (generate-new-buffer " *nowsync pull errors*" t)) (label (format "%s on %s" scope origin)) (start (float-time))
         output cancelled timer page process
         (cancel (lambda ()
                   (when (process-live-p process)
                     (setq cancelled t)
                     (signal-process process 'SIGTERM)))))
    (setq page (nowsync--page "pull" (lambda () (insert "Reading " label "\n")) nil `(("c" . ,cancel))))
    (setq process
          (nowsync--spawn
           (list "pull" origin scope "--json")
           (lambda (chunk) (push chunk output))
           (lambda (process)
             (cancel-timer timer)
             (nowsync--pulled page label (apply #'concat (nreverse output)) (process-exit-status process) cancelled
                              (with-current-buffer errors (string-trim (buffer-string))))
             (kill-buffer errors))
           errors)
          nowsync--pull process
          timer (run-at-time 1 1 (lambda ()
                                   (when (buffer-live-p page)
                                     (nowsync--fill page (lambda ()
                                                           (insert (if cancelled "Cancelling " "Reading ") label
                                                                   (format "  %d s so far\nPress c to cancel. Closing this page does not stop it.\n" (- (float-time) start)))))))))))

(defun nowsync--pulled (page label output status cancelled errors)
  "Show on PAGE how the pull LABEL ended.
OUTPUT is its report, STATUS its exit status and ERRORS its diagnostics.
CANCELLED says whether the user has stopped it."
  (let* ((report (ignore-errors (nowsync--parse output)))
         (rows (and report (nowsync--pull-rows report)))
         (count (lambda (result) (cl-count result rows :key #'car :test #'equal)))
         (total (length (alist-get 'fields report)))
         (written (cl-loop for x in (alist-get 'fields report)
                           when (and (equal (alist-get 'result x) "opened") (member (alist-get 'state x) '("created" "updated")) (alist-get 'path x))
                           collect (alist-get 'path x)))
         (kept (nowsync--written written))
         (complete (and report (not cancelled) (eql status 0) (= (funcall count "opened") total) (not (alist-get 'problems report)) (= kept 0)))
         (summary
          (concat label "  "
                  (cond
                   (complete (if (= total 0) "nothing to open" (format "opened all %d" total)))
                   (report (format "opened %d of %d, not complete%s" (funcall count "opened") total
                                   (if (> kept 0) ". Some buffers have unsaved edits and were kept" "")))
                   (cancelled "cancelled without a result. Check the workspace for completed reads")
                   (t (let ((err (ignore-errors (nowsync--parse errors))))
                        (if (alist-get 'outcome err) (nowsync--explain err) "the pull ended without a result. Run nowsync doctor")))))))
    (when (buffer-live-p page)
      (nowsync--fill page
                     (lambda ()
                       (insert summary "\n" (if written "Press RET on a script to open it.\n\n" "\n"))
                       (dolist (result '("failed" "cancelled" "kept" "opened" "skipped"))
                         (pcase-dolist (`(,kind ,text ,path) rows)
                           (when (equal kind result)
                             (insert (propertize (format "%-9s %s\n" kind text) 'nowsync-path path
                                                 'face (if (member kind '("failed" "kept" "cancelled")) 'nowsync-warning 'default))))))))
      (with-current-buffer page
        (setq nowsync--enter (lambda ()
                               (let ((path (get-text-property (point) 'nowsync-path)))
                                 (if path (nowsync--open path) (user-error "NowSync: no script on this line")))))))
    (nowsync--say summary (not complete))))


;;;; Connection commands and the mode

;;;###autoload
(defun nowsync-start ()
  "Connect to the service now."
  (interactive)
  (unless (memq nowsync--state '(connected connecting))
    (setq nowsync--attempts 0)
    (nowsync--connect)))

(defun nowsync-stop ()
  "End the connection of this Emacs."
  (interactive)
  (nowsync--drop)
  (nowsync--set 'stopped))

(defun nowsync-status ()
  "Show the connection and the state of this file."
  (interactive)
  (nowsync--say (string-trim (string-join (list (symbol-name nowsync--state) (or nowsync--protocol "") (or nowsync--root "")
                                                (or nowsync--reason "") (string-trim (or (nowsync--mode-line) "")))
                                          " "))))

(defun nowsync--leave ()
  "Cancel an open review while there is still a connection, then end it."
  (when-let* ((review nowsync--active) ((nowsync--review-waiting review)) ((not (nowsync--review-sent review))) ((eq nowsync--state 'connected)))
    (setq nowsync--active nil)
    (let (answered (limit (+ (float-time) 1)))
      (nowsync--request "edit.cancel" `((jobId . ,(nowsync--review-job review))) (lambda (&rest _) (setq answered t)))
      (while (and (not answered) (< (float-time) limit)) (accept-process-output nil 0.05))))
  (when (process-live-p nowsync--pull) (signal-process nowsync--pull 'SIGTERM))
  (nowsync-stop))

;;;###autoload
(define-minor-mode nowsync-mode
  "Connect this Emacs to NowSync, so that the browser can open scripts here."
  :global t
  (let ((change (if nowsync-mode #'add-hook #'remove-hook)))
    (funcall change 'find-file-hook #'nowsync--found)
    (funcall change 'after-set-visited-file-name-hook #'nowsync--renamed)
    (funcall change 'kill-emacs-hook #'nowsync--leave))
  (if (not nowsync-mode) (nowsync--leave)
    (nowsync--ignore-local-variables (nowsync--configured-root))
    (cl-pushnew '(nowsync--record (:eval (nowsync--mode-line))) mode-line-misc-info :test #'equal)
    (nowsync-start)))

;; Evil would hide the keys of these buffers.
(declare-function evil-set-initial-state "ext:evil-core")
(declare-function ediff-buffers "ediff")
(with-eval-after-load 'evil
  (evil-set-initial-state 'nowsync-page-mode 'emacs)
  (evil-set-initial-state 'nowsync-explorer-mode 'emacs))

(provide 'nowsync)
;;; nowsync.el ends here
