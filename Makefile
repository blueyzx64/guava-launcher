# Guava Launcher. Needs: gnome-extensions, glib-compile-schemas, node (>= 22), eslint.
UUID    := guava-launcher@guava
SRC     := src
DIST    := dist
ZIP     := $(DIST)/$(UUID).shell-extension.zip

.PHONY: check test lint schema-check review-check pack install uninstall clean

check: lint schema-check test review-check

review-check:
	node tools/review-check.mjs

test:
	node --test tests/

lint:
	eslint .

schema-check:
	glib-compile-schemas --strict --dry-run $(SRC)/schemas

pack: schema-check
	@mkdir -p $(DIST)
	cd $(SRC) && gnome-extensions pack --force --extra-source=ui --extra-source=model --extra-source=lib \
		--extra-source=controller.js --extra-source=../LICENSE -o ../$(DIST) .
	@test -f $(ZIP)

install: pack
	gnome-extensions install --force $(ZIP)

uninstall:
	gnome-extensions uninstall $(UUID)

clean:
	rm -rf $(DIST)
