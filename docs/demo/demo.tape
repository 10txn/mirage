# Records the README demo. Run from the repo root: vhs docs/demo/demo.tape
# Uses a separate "demo" vault so your own vaults are never touched.

Output docs/demo.gif
Output docs/demo.mp4

Require mirage

Set Shell bash
Set FontSize 20
Set Width 1200
Set Height 640
Set Padding 28
Set Theme "Catppuccin Mocha"
Set TypingSpeed 40ms

Hide
Type "cd docs/demo && export PS1='$ ' && alias mirage='mirage -v demo'"
Enter
Type "mirage vault clear 2>/dev/null && mirage redact -q reply-real.txt > reply.txt"
Enter
Sleep 4s
Type "clear"
Enter
Sleep 1s
Show

Type "cat email.txt"
Sleep 300ms
Enter
Sleep 3s

Hide
Type "clear"
Enter
Show

Type "mirage redact email.txt"
Sleep 300ms
Enter
Sleep 5s

Hide
Type "clear"
Enter
Show

Type "# paste that into any AI. Its reply only knows the fakes:"
Enter
Type "cat reply.txt"
Sleep 300ms
Enter
Sleep 3s
Type "mirage restore reply.txt"
Sleep 300ms
Enter
Sleep 5s

Hide
Type "rm -f reply.txt && mirage vault clear 2>/dev/null"
Enter
