# grep -r over one package (vendor/golang.org/x/sys/unix, 270+ files)
cd "$1" && grep -r 'func ' pkg/vendor/golang.org/x/sys/unix | wc -l
