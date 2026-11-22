UUID := dbox-indicator@alcoceba.github.io
BUNDLE := $(UUID).shell-extension.zip

.PHONY: test pack install uninstall enable disable visual-test devkit logs clean

test:
	gjs -m tests/test_status_parser.js
	gjs -m tests/test_dropbox_client.js

pack:
	gnome-extensions pack . \
		--extra-source=lib \
		--extra-source=ui \
		--extra-source=icons \
		--schema=schemas/org.gnome.shell.extensions.dbox-indicator.gschema.xml \
		--force

install: pack
	gnome-extensions install --force $(BUNDLE)

uninstall:
	gnome-extensions uninstall $(UUID)

enable:
	gnome-extensions enable $(UUID)

disable:
	gnome-extensions disable $(UUID)

devkit: visual-test

visual-test:
	@if ! command -v mutter-devkit >/dev/null 2>&1 \
		&& ! [ -x /usr/libexec/mutter-devkit ] \
		&& ! [ -x /usr/lib/mutter-devkit ] \
		&& ! rpm -q mutter-devkit >/dev/null 2>&1; then \
		echo "Error: mutter-devkit is not installed."; \
		echo "On Fedora, install it with: sudo dnf install mutter-devkit"; \
		exit 1; \
	fi
	@$(MAKE) install
	@echo "Launching GNOME Shell 51 devkit with $(UUID) enabled..."
	dbus-run-session -- bash -c '\
		gnome-shell --devkit --wayland & \
		SHELL_PID=$$!; \
		trap "kill $$SHELL_PID 2>/dev/null || true" INT TERM; \
		for _ in $$(seq 1 40); do \
			kill -0 "$$SHELL_PID" 2>/dev/null || exit 1; \
			if gdbus call --session --dest org.freedesktop.DBus \
				--object-path /org/freedesktop/DBus \
				--method org.freedesktop.DBus.NameHasOwner org.gnome.Shell 2>/dev/null | grep -q true; then \
				gnome-extensions enable "$(UUID)" || true; \
				break; \
			fi; \
			sleep 0.5; \
		done; \
		wait "$$SHELL_PID"'

logs:
	journalctl -f /usr/bin/gnome-shell | grep -iE 'dbox-indicator|$(UUID)|JS ERROR'

clean:
	rm -f $(BUNDLE)
