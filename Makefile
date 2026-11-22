UUID := dbox-indicator@alcoceba.github.io
BUNDLE := $(UUID).shell-extension.zip

.PHONY: test pack install uninstall enable disable logs clean

test:
	gjs -m tests/test_status_parser.js
	gjs -m tests/test_dropbox_client.js

pack:
	gnome-extensions pack . \
		--extra-source=lib \
		--extra-source=ui \
		--extra-source=icons \
		--force

install: pack
	gnome-extensions install --force $(BUNDLE)

uninstall:
	gnome-extensions uninstall $(UUID)

enable:
	gnome-extensions enable $(UUID)

disable:
	gnome-extensions disable $(UUID)

logs:
	journalctl -f /usr/bin/gnome-shell | grep -iE 'dbox-indicator|$(UUID)|JS ERROR'

clean:
	rm -f $(BUNDLE)
