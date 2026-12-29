;;; nowsync-test.el --- Tests of nowsync.el -*- lexical-binding: t; -*-

;; emacs -Q --batch -L clients/emacs -l clients/emacs/tests/nowsync-test.el -f ert-run-tests-batch-and-exit
;; The workflow test builds the real nowsync and plays the browser itself.  It
;; uses its own NOWSYNC_ROOT and contacts no instance.

;;; Code:

(require 'ert)
(require 'nowsync)

(defconst nowsync-test--repo (expand-file-name "../../../" (file-name-directory (or load-file-name buffer-file-name))))
(defvar nowsync-test--notes nil "What the user was told, newest first.")
(advice-add 'nowsync--say :before (lambda (text &rest _) (push (substring-no-properties text) nowsync-test--notes)))

(defun nowsync-test--wait (what check)
  "Wait until CHECK returns something, or fail because of WHAT."
  (let ((limit (+ (float-time) 20)) value)
    (while (not (or (setq value (funcall check)) (> (float-time) limit))) (accept-process-output nil 0.02))
    (or value (error "Timed out: %s; notes %S" what nowsync-test--notes))))
(defun nowsync-test--note (pattern)
  "Wait until the user was told something that matches PATTERN."
  (nowsync-test--wait pattern (lambda () (cl-find-if (lambda (note) (string-match-p pattern note)) nowsync-test--notes))))
(defun nowsync-test--bytes (path)
  "Return the bytes of the file PATH."
  (with-temp-buffer (set-buffer-multibyte nil) (insert-file-contents-literally path) (buffer-string)))
(defun nowsync-test--write (path bytes)
  "Write BYTES to PATH."
  (let ((coding-system-for-write 'binary)) (write-region bytes nil path nil 'silent)))
(defmacro nowsync-test--in-folder (name &rest body)
  "Run BODY with NAME bound to a new folder."
  (declare (indent 1))
  `(let ((,name (file-name-as-directory (file-truename (make-temp-file "ns" t)))))
     (unwind-protect (progn ,@body) (delete-directory ,name t))))

(ert-deftest nowsync-script-permission-hint ()
  (dolist (job '(((state . "unknown") (problems . ("delivery_unknown")))
                 ((state . "rejected") (value . "not_saved") (problems . ("delivery_unknown")))))
    (should (string-match-p "possible cause.*403.*snc_required_script_writer_permission" (nowsync--describe job)))))

(ert-deftest nowsync-last-check-sent-nothing ()
  (let ((text (nowsync--describe '((state . "rejected") (problems . ("update_rejected"))))))
    (should (string-match-p "was not sent.*last check.*nothing was sent" text))
    (should-not (string-match-p "refused\\|role\\|403" text)))
  (should (string-match-p "class" (nowsync--explain '((outcome . "unsupported_field"))))))

(ert-deftest nowsync-explains-every-outcome ()
  (should (string-match-p "update set switch.*earlier push.*two minutes.*NowSync popup"
                          (nowsync--explain '((outcome . "provider_unavailable")))))
  (should (string-match-p "cannot read which application the current update set belongs to.*push again"
                          (nowsync--explain '((outcome . "set_scope_unknown")))))
  (should (string-match-p "could not be read just now.*try again" (nowsync--explain '((outcome . "set_unknown")))))
  (let* ((schema (with-temp-buffer (insert-file-contents (concat nowsync-test--repo "contracts/v1/schema.json")) (nowsync--parse (encode-coding-string (buffer-string) 'utf-8))))
         (outcomes (alist-get 'enum (alist-get 'Outcome (alist-get '$defs schema)))))
    (should (> (length outcomes) 30))
    ;; These show an error in a client, not something that the user can act on.
    (dolist (outcome (cl-set-difference outcomes '("parse_error" "invalid_request" "method_not_found" "invalid_params" "incompatible_major"
                                                   "field_unavailable" "job_active" "no_text" "unsupported_guard" "invalid_update")
                                        :test #'equal))
      (should (cons outcome (assoc outcome nowsync--outcomes)))
      (should-not (equal (nowsync--explain `((outcome . ,outcome))) "the service refused the request")))))

(ert-deftest nowsync-has-the-version-of-the-release ()
  (let ((version (string-trim (nowsync-test--bytes (concat nowsync-test--repo "packaging/VERSION")))))
    (should (string-search (concat "\n;; Version: " version "\n") (nowsync-test--bytes (concat nowsync-test--repo "clients/emacs/nowsync.el"))))))

(ert-deftest nowsync-rpc-takes-pieces-and-refuses-bad-requests ()
  (let* (sent result (peer (make-nowsync--peer :write (lambda (line) (push (nowsync--parse line) sent))
                                               :handlers `(("echo" ((text . string)) . ,(lambda (p reply) (funcall reply p)))
                                                           ("bad" nil . ,(lambda (&rest _) (error "Secret"))))))
         (outcome (lambda () (alist-get 'outcome (alist-get 'data (alist-get 'error (car sent)))))))
    (let ((bytes (encode-coding-string "{\"id\":\"s1\",\"jsonrpc\":\"2.0\",\"method\":\"echo\",\"params\":{\"text\":\"字\"}}\n" 'utf-8)))
      (dolist (byte (string-to-list bytes)) (nowsync--feed peer (unibyte-string byte))))
    (should (equal (alist-get 'text (alist-get 'result (car sent))) "字"))
    (pcase-dolist (`(,line . ,want) '(("nonsense" . "parse_error") ("[]" . "invalid_request")
                                      ("{\"id\":1,\"method\":\"no\",\"params\":{}}" . "method_not_found")
                                      ("{\"id\":1,\"method\":\"echo\",\"params\":{\"text\":1}}" . "invalid_params")
                                      ("{\"id\":1,\"method\":\"echo\",\"params\":{\"text\":\"\",\"more\":1}}" . "invalid_params")
                                      ("{\"id\":1,\"method\":\"bad\",\"params\":{}}" . "internal_error")))
      (nowsync--feed peer (concat line "\n"))
      (should (equal (funcall outcome) want)))
    (nowsync--ask peer "x" nil 5 (lambda (e r) (setq result (list e r))))
    (should (equal (alist-get 'params (car sent)) nil))
    (nowsync--feed peer (format "{\"id\":%d,\"result\":{\"a\":false}}\n" (alist-get 'id (car sent))))
    (should (equal result '(nil ((a . :false)))))
    (nowsync--ask peer "x" nil 0.05 (lambda (e _) (setq result e)))
    (nowsync-test--wait "time limit" (lambda () (equal result '((outcome . "timeout")))))
    (nowsync--ask peer "x" nil 5 (lambda (e _) (setq result e)))
    (nowsync--close peer)
    (should (equal result '((outcome . "disconnected"))))))

(ert-deftest nowsync-finds-the-program-in-absolute-folders-only ()
  (nowsync-test--in-folder folder
    (let ((default-directory folder) (program (concat folder "nowsync-x" (if (eq system-type 'windows-nt) ".exe" ""))))
      (nowsync-test--write program "")
      (set-file-modes program #o700)
      (let ((nowsync-command '("nowsync-x")))
        (let ((exec-path '("." "" nil))) (should-not (nowsync--program)))
        (let ((exec-path (list "." folder))) (should (equal (nowsync--program) program))))
      (let ((nowsync-command (list program))) (should (equal (nowsync--program) program))))))

(ert-deftest nowsync-compares-texts ()
  (let ((show (lambda (old new) (with-temp-buffer (nowsync--insert-diff old new) (substring-no-properties (buffer-string))))))
    (should (equal (funcall show "a\nb\nc\n" "a\nx\nc\n") "@@ line 1, now 1 @@\n a\n-b\n+x\n c\n"))
    (should (equal (funcall show "a\n" "a") "@@ line 1, now 1 @@\n-a\n+a\n\\ No newline at end of file\n"))
    (should (string-search "No differences" (funcall show "a\r\n" "a\r\n")))
    (should-not (string-search "\r" (funcall show "a\r\nb\r\n" "a\r\nc\r\n")))
    (should (string-search "-a\r\n+a\n" (funcall show "a\r\n" "a\n")))
    (should (equal (funcall show "" "a\n") "@@ line 1, now 1 @@\n+a\n")))
  ;; Applying the signs gives both texts back.
  (random "nowsync")
  (dotimes (_ 200)
    (let* ((text (lambda () (cl-loop repeat (random 9) collect (string (+ ?a (random 3))))))
           (old (funcall text)) (new (funcall text)) (rows (nowsync--compare old new)))
      (should (equal old (cl-loop for (sign . line) in rows unless (eq sign ?+) collect line)))
      (should (equal new (cl-loop for (sign . line) in rows unless (eq sign ?-) collect line))))))

(ert-deftest nowsync-calls-only-full-proof-verified ()
  (should (string-prefix-p "verified" (nowsync--describe '((state . "verified") (value . "matched") (capture . "proven")))))
  (dolist (job '(((state . "verified") (value . "matched")) ((state . "new thing")) ((state . "unknown"))))
    (should (string-prefix-p "unknown" (nowsync--describe job)))))

;;;; An instance that NowSync treats as production

(defun nowsync-test--review (production since &optional reasons moved)
  "Return the text of a review, and whether it can be sent.
PRODUCTION, SINCE, REASONS and MOVED are parts of the answer of the service."
  (let ((review (make-nowsync--review)) (nowsync--active nil) (inhibit-message t))
    (save-window-excursion
      (nowsync--show-review
       review `((job . ((state . ,(if reasons "held" "awaiting_approval")) (origin . "https://acmedev.service-now.com") (table . "sys_script_include")
                        (recordId . ,(make-string 32 ?1)) (field . "script")))
                (user . ((id . ,(make-string 32 ?2)) (name . "Dev Example"))) (remoteRevision . "8") (remote . "a") (local . "b")
                ,@(when moved `((recordMoved . ,moved)))
                (production . ,production) (preconditions . ,reasons) ,@(when since `((notProductionSince . ,since))) (reviewId . "r1")))
      (let ((page (nowsync--review-page review)))
        (prog1 (with-current-buffer page
                 (cons (substring-no-properties (buffer-string))
                       (condition-case nil
                           (cl-letf (((symbol-function 'nowsync--decide) (lambda (_) t))) (nowsync-page-enter) t)
                         (user-error nil))))
          (when (buffer-live-p page) (kill-buffer page)))))))

(ert-deftest nowsync-pushes-to-production-only-with-the-mark ()
  (let ((sentence "NowSync treats this instance as production. You marked it as not production on 2026-12-28."))
    (pcase-let ((`(,text . ,sendable) (nowsync-test--review t "2026-12-28")))
      (should sendable)
      (should (string-search sentence text))
      (should-not (string-search "blocked" text)))
    ;; Without a mark, or with anything but a date, production stays read-only.
    (dolist (since '(nil t :false "" "yes" 20261228 "2026-12-28T01:30:00Z" "2026-12-28\nPress RET"))
      (pcase-let ((`(,text . ,sendable) (nowsync-test--review t since)))
        (should-not sendable)
        (should-not (string-search "You marked" text))
        (should (string-search "production check blocked this push" text))
        (should (string-search "nowsync push not-production <origin>" text))))
    ;; The mark does not outweigh any other reason, nor the answer of the service.
    (dolist (reason '("set_closed" "production"))
      (pcase-let ((`(,text . ,sendable) (nowsync-test--review t "2026-12-28" (list reason))))
        (should-not sendable)
        (should (string-search sentence text))))
    (pcase-let ((`(,text . ,sendable) (nowsync-test--review :false nil)))
      (should sendable)
      (should-not (string-search "production" text)))))

(ert-deftest nowsync-review-says-when-only-the-revision-has-changed ()
  (let ((line "\nThe record changed: revision 7, now 8. This field on the instance matches your base exactly."))
    (pcase-dolist (`(,more . ,end) '((nil . "") (((updatedBy . "dev.example") (updatedOn . "2026-01-02 03:04:05")) . " Last change by dev.example on 2026-01-02 03:04:05 UTC.")
                                     (((updatedBy . "dev.example")) . " Last change by dev.example.")))
      (pcase-let ((`(,text . ,sendable) (nowsync-test--review :false nil nil `((fromRevision . "7") ,@more))))
        (should sendable)
        (should (string-search (concat line end "\n") text))))
    (should-not (string-search "The record changed" (car (nowsync-test--review :false nil))))))

(ert-deftest nowsync-says-what-its-review-shows ()
  (let* (sent (link (make-nowsync--link)) (nowsync--link link))
    (setf (nowsync--link-peer link) (make-nowsync--peer :write (lambda (line) (push (nowsync--parse line) sent))))
    (nowsync--greet link)
    (let ((names (mapcar (lambda (c) (alist-get 'name c)) (alist-get 'wanted (alist-get 'params (car sent))))))
      (should (member "push.not-production" names))
      (should (member "push.record-moved" names))
      (should (equal (length names) (length (delete-dups names)))))
    (nowsync--close (nowsync--link-peer link))))

;;;; The whole workflow

(defconst nowsync-test--record (make-string 32 ?1))
(defvar nowsync-test--revision)
(defvar nowsync-test--text)
(defvar nowsync-test--updates)
(defvar nowsync-test--lose)
(defvar nowsync-test--entries)
(defvar nowsync-test--denied nil "Whether the account may not read update sets.")
(defconst nowsync-test--identity
  `((origin . "https://acmedev.service-now.com") (production . :false)
    (user . ((id . ,(make-string 32 ?2)) (name . "Dev Example"))) (scope . ((id . "global") (name . "global")))
    (updateSet . ((id . ,(make-string 32 ?3)) (name . "Greeting work") (state . "in progress") (isDefault . :false)))))

(defun nowsync-test--browser ()
  "Return the handlers of a browser that knows one record."
  (let ((strings (lambda (&rest names) (mapcar (lambda (name) (cons name 'string)) names)))
        (stamp '((updatedOn . "2026-01-02 03:04:05") (updatedBy . "dev.example"))))
    `(("provider.identity" ,(funcall strings 'origin) . ,(lambda (_ reply) (funcall reply nowsync-test--identity)))
      ("provider.read" ((fields . list) ,@(funcall strings 'origin 'table 'recordId))
       . ,(lambda (p reply)
            (let-alist p
              (funcall reply `((origin . ,.origin) (table . ,.table) (recordId . ,.recordId) (userId . ,(make-string 32 ?2)) (name . "Greeting")
                               (revision . ,nowsync-test--revision) (scope . ((id . "global") (name . "global")))
                               (fields . [((field . "script") (access . "present") (text . ,nowsync-test--text))]))))))
      ("provider.update" ,(funcall strings 'operationId 'origin 'table 'recordId 'field 'text 'revision 'scopeId 'updateSetId 'userId)
       . ,(lambda (p reply)
            (let-alist p
              (cl-incf nowsync-test--updates)
              (setq nowsync-test--revision (number-to-string (1+ (string-to-number nowsync-test--revision))) nowsync-test--text .text)
              (when nowsync-test--lose (error "The reply is lost"))
              (setq nowsync-test--entries (vector `((id . ,(make-string 32 ?5)) (updateSetId . ,.updateSetId)
                                                    (revision . ,(number-to-string nowsync-test--updates)) ,@stamp)))
              (funcall reply `((origin . ,.origin) (table . ,.table) (recordId . ,.recordId) (revision . ,nowsync-test--revision) ,@stamp)))))
      ("provider.capture" ,(funcall strings 'origin 'table 'recordId 'updateSetId)
       . ,(lambda (p reply)
            (let-alist p (funcall reply `((origin . ,.origin) (table . ,.table) (recordId . ,.recordId) (entries . ,nowsync-test--entries))))))
      ("provider.updates" ((offset . number) (limit . number) ,@(funcall strings 'origin 'updateSetId))
       . ,(lambda (p reply)
            (let-alist p
              (funcall reply `((origin . ,.origin) (updateSetId . ,.updateSetId) (userId . ,(make-string 32 ?2)) (offset . ,.offset)
                               ,@(if nowsync-test--denied '((access . "denied") (count . 0) (entries . []))
                                   `((access . "present") (count . 1)
                                     (entries . [((id . ,(make-string 32 ?5)) (name . "Greeting") (table . "sys_script_include")
                                                  (recordId . ,nowsync-test--record))])))))))))))

(defun nowsync-test--page (name)
  "Wait for the page NAME, select it and return its text."
  (let ((buffer (nowsync-test--wait name (lambda () (get-buffer (format "*NowSync %s*" name))))))
    (set-buffer buffer)
    (substring-no-properties (buffer-string))))

(defmacro nowsync-test--answering (answer &rest body)
  "Run BODY while each question to the user gets ANSWER."
  (declare (indent 1))
  `(cl-letf (((symbol-function 'yes-or-no-p) (lambda (_) (equal ,answer "yes")))
             ((symbol-function 'completing-read)
              (lambda (_ choices &rest _) (cl-find-if (lambda (name) (string-search ,answer name)) (all-completions "" choices)))))
     ,@body))

(ert-deftest nowsync-real-program-with-a-fake-browser ()
  (skip-unless (executable-find "go"))
  (let* ((root (file-truename (make-temp-file (if (eq system-type 'windows-nt) "ns" "/tmp/ns") t)))
         (bin (expand-file-name "nowsync.exe" root)) (origin "https://acmedev.service-now.com")
         (process-environment (cons (concat "NOWSYNC_ROOT=" root) process-environment))
         (nowsync-command (list bin)) (require-final-newline t) (mode-require-final-newline t)
         (nowsync-test--revision "7") (nowsync-test--text "字\r\ntwo") (nowsync-test--updates 0) (nowsync-test--lose nil) (nowsync-test--entries []) (nowsync-test--denied nil)
         (inhibit-message t) (enable-local-variables :all) (enable-local-eval t)
         browser peer path file ask old-environment)
    (setq old-environment (default-value 'process-environment))
    (set-default 'process-environment process-environment)
    (unwind-protect
        (progn
          (let ((default-directory nowsync-test--repo) (process-environment (append '("GOPROXY=off" "CGO_ENABLED=0") process-environment)))
            (should (eql 0 (call-process "go" nil nil nil "build" "-o" bin "./cmd/nowsync"))))
          (nowsync-mode 1)
          (nowsync-test--wait "registration" (lambda () (memq nowsync--state '(connected failed))))
          (should (eq nowsync--state 'connected))
          ;; A second line connection plays the browser.
          (setq browser (nowsync--spawn '("connect") (lambda (chunk) (nowsync--feed peer chunk)) #'ignore)
                peer (make-nowsync--peer :handlers (nowsync-test--browser) :write (lambda (text) (process-send-string browser text)))
                ask (lambda (method params)
                      (let (done err result)
                        (nowsync--ask peer method params 15 (lambda (e r) (setq done t err e result r)))
                        (nowsync-test--wait method (lambda () done))
                        (should-not err)
                        result)))
          (funcall ask "session.hello"
                   `((major . 1) (minor . 1) (kind . "browser") (clientId . "fake")
                     (wanted . ,(vconcat (mapcar (lambda (name) `((name . ,name) (version . 1)))
                                                 '("provider.register" "provider.read" "provider.identity" "provider.update" "provider.capture"
                                                   "provider.updates" "field.open"))))))
          (funcall ask "provider.register" nowsync-test--identity)

          ;; Open
          (let ((result (funcall ask "field.open" `((origin . ,origin) (table . "sys_script_include") (recordId . ,nowsync-test--record)
                                                    (field . "script") (preferredEditor . "emacs")))))
            (should (equal (alist-get 'route result) "delivered"))
            (should (equal (alist-get 'editor result) "emacs"))
            (setq path (alist-get 'path result) file (get-file-buffer path)))
          (should file)
          (set-buffer file)
          (should (equal (buffer-string) "字\ntwo"))
          (should (string-search "synced" (nowsync--mode-line)))
          (should nowsync-file-mode)

          ;; Refresh
          (setq nowsync-test--revision "8" nowsync-test--text "next\r\ntwo")
          (nowsync-refresh)
          (nowsync-test--wait "refresh" (lambda () (with-current-buffer file (string-prefix-p "next" (buffer-string)))))
          (goto-char (point-min))
          (delete-region (point) (line-end-position))
          (insert "mine")
          (nowsync-refresh)
          (nowsync-test--note "unsaved changes were kept")
          (should-error (nowsync-push) :type 'user-error)
          ;; Saving keeps the line ending and adds no final newline.
          (save-buffer)
          (nowsync-test--note "local changes")
          (should (equal (nowsync-test--bytes path) "mine\r\ntwo"))
          (should-not (cl-set-difference (directory-files (file-name-directory path)) '("." ".." "Greeting.script.js") :test #'equal))

          ;; Push
          (nowsync-push)
          (nowsync-test--note "push is off")
          (should (eql 0 (call-process bin nil nil nil "push" "enable" origin "--yes")))
          (set-buffer file)
          (nowsync-push)
          (let ((text (nowsync-test--page "push")))
            (should (string-search "Greeting work" text))
            (should (string-search "-next\n+mine\n two" text)))
          (nowsync-test--answering "no" (nowsync-page-enter))
          (nowsync-test--note "push cancelled")
          (should-not (get-buffer "*NowSync push*"))
          (set-buffer file)
          (nowsync-push)
          (nowsync-test--page "push")
          (kill-buffer)                 ; Closing the review cancels it too.
          (should-not nowsync--active)
          (should (eql nowsync-test--updates 0))
          (set-buffer file)
          (nowsync-push)
          (nowsync-test--page "push")
          (nowsync-test--answering "yes" (nowsync-page-enter))
          (should (string-search "Greeting work" (nowsync-test--note "verified")))
          (should (eql nowsync-test--updates 1))
          (should (equal nowsync-test--text "mine\r\ntwo"))
          (nowsync-test--wait "synced" (lambda () (with-current-buffer file (string-search "synced" (nowsync--mode-line)))))
          (set-buffer file)
          (nowsync-report)
          (should (string-match-p "1 record\n.*Greeting" (nowsync-test--page "report")))
          (setq nowsync-test--denied t)
          (set-buffer file)
          (nowsync-report)
          (nowsync-test--note "your account may not read update sets on this instance")

          ;; Someone else edits another field of the record.
          (setq nowsync-test--revision "10")
          (set-buffer file)
          (goto-char (point-min))
          (insert "ours ")
          (save-buffer)
          (nowsync-push)
          (let ((text (nowsync-test--page "push")))
            (should (string-search "The record changed: revision 9, now 10. This field" text))
            (should-not (string-search "blocked" text)))
          (kill-buffer)

          ;; Someone else edits this field.
          (setq nowsync-test--revision "11" nowsync-test--text "theirs\r\ntwo")
          (set-buffer file)
          (nowsync-push)
          (should (string-match-p "blocked[^z]*has changed" (nowsync-test--page "push")))
          (should-error (nowsync-page-enter) :type 'user-error)
          (nowsync-page-close)
          (set-buffer file)
          (nowsync-conflict)
          (nowsync-test--page "conflict")
          (nowsync-test--answering "Keep remote" (nowsync-page-enter))
          (nowsync-test--note "took the text")
          (should (equal (with-current-buffer file (buffer-string)) "theirs\ntwo"))
          (set-buffer file)
          (nowsync-test--answering "local text" (nowsync-history))
          (should (equal (with-current-buffer (window-buffer) (buffer-string)) "ours mine\ntwo"))

          ;; The explorer and the diff
          (nowsync-explorer)
          (with-current-buffer "*NowSync files*"
            (nowsync-test--wait "states" (lambda () (string-search "synced" (buffer-string))))
            (goto-char (point-min))
            (nowsync-explorer-diff))
          (should (string-search "No differences" (nowsync-test--page "diff")))
          (should (equal (nowsync--files) '("acmedev/global/sys_script_include/Greeting.script.js")))

          ;; The browser updates the record, but its answer is lost.
          (setq nowsync-test--lose t nowsync-test--notes nil)
          (set-buffer file)
          (goto-char (point-min))
          (insert "again ")
          (save-buffer)
          (nowsync-push)
          (nowsync-test--page "push")
          (nowsync-test--answering "yes" (nowsync-page-enter))
          (nowsync-test--note "unknown")
          (nowsync-queue)
          (should (string-search "unknown" (nowsync-test--page "queue")))
          (nowsync-page-enter)
          (nowsync-test--note "capture not proven")
          (should (eql nowsync-test--updates 2))

          ;; Text of the instance sets nothing here and keeps its bytes, however the file is opened.
          (with-current-buffer file (set-buffer-modified-p nil) (kill-buffer))
          (let ((bytes (concat "\xef\xbb\xbf// -*- mode: text; coding: latin-1 -*-\r\na\r\nb\r\nc\r\nlone\n\xc3\xa9\r\n// Local" " Variables:\n// eval: (setq nowsync-test--lose 'evaluated)\n// fill-column: 7\n// End:")))
            (nowsync-test--write path bytes)
            (setq file (find-file-noselect path))
            (with-current-buffer file
              (nowsync-test--wait "adoption" (lambda () nowsync-file-mode))
              (should (eq nowsync-test--lose t))
              (should-not (eql fill-column 7))
              (should (derived-mode-p 'js-mode))
              (goto-char (point-max))
              (insert "x")
              (save-buffer)
              (should (equal (nowsync-test--bytes path) (concat bytes "x")))))

          ;; The service comes back after it was stopped.
          (let ((nowsync--delays '(0.1 0.1 1 1 1)))
            (call-process bin nil nil nil "stop")
            (nowsync-test--wait "lost connection" (lambda () (not (eq nowsync--state 'connected))))
            (nowsync-test--wait "new connection" (lambda () (eq nowsync--state 'connected)))))
      (nowsync-mode -1)
      (when browser (delete-process browser))
      (when (file-exists-p bin) (call-process bin nil nil nil "stop"))
      (set-default 'process-environment old-environment)
      (dolist (buffer (buffer-list))
        (when (string-prefix-p root (or (buffer-file-name buffer) "")) (with-current-buffer buffer (set-buffer-modified-p nil) (kill-buffer))))
      (sleep-for 0.3)
      (delete-directory root t))))

(provide 'nowsync-test)
;;; nowsync-test.el ends here
