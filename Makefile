REPO := $(abspath $(dir $(lastword $(MAKEFILE_LIST))))

.PHONY: install uninstall update test board

install:
	npm install
	node scripts/install.mjs
	npm test --workspace agency-core --silent

uninstall:
	node scripts/uninstall.mjs

update:
	git pull
	npm install

test:
	npm test --workspace agency-core --workspace opencode-agency --silent

board:
	npm run board --workspace agency-board
