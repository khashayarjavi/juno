# make verify: typecheck -> lint -> unit tests -> container build and checks.
# One command, one answer. Each stage stops the run on failure.

COMPOSE := docker compose -f containers/docker-compose.yml

.PHONY: verify verify-rootless mediated-e2e typecheck lint test test-watch build stage containers smoke clean

verify:
	$(MAKE) typecheck
	$(MAKE) lint
	$(MAKE) test
	$(MAKE) containers
	@echo "make verify: GREEN"

typecheck:
	npx tsc -p tsconfig.json --noEmit
	if [ -d packages/app ]; then npx tsc -p packages/app/tsconfig.json --noEmit; fi

# The second step proves the no-shell rule is live through the real ESLint CLI:
# a deliberately non-conforming file must be rejected (DECISIONS.md D-012).
# The third proves the module-boundary rule the same way (spec/architecture.md §5.3, D-481), and the fourth proves the
# pull request North Star check rejects a description without its Layer and North Star lines (D-480).
# Then rule 12: the hidden-character scan proves it rejects planted characters,
# and then scans the repository (DECISIONS.md D-058).
lint:
	npx eslint --max-warnings 0 .
	@if npx eslint --stdin --stdin-filename packages/runner/src/lint-probe.ts < test/lint/fixtures/exec-probe.ts.txt > /dev/null; then \
		echo "lint self-test FAILED: the exec() probe passed lint"; exit 1; \
	else \
		echo "lint self-test: exec() probe rejected, as required"; \
	fi
	@if npx eslint --stdin --stdin-filename packages/runner/src/boundary-probe.ts < test/lint/fixtures/boundary-probe.ts.txt > /dev/null; then \
		echo "lint self-test FAILED: the module-boundary probe passed lint"; exit 1; \
	else \
		echo "lint self-test: module-boundary probe rejected, as required"; \
	fi
	node tools/check-north-star.mjs --self-test
	node tools/check-unicode.js --self-test
	node tools/check-unicode.js

test:
	npx vitest run $(VITEST_ARGS)

test-watch:
	npx vitest

# The capability definitions the built code loads at run time (the hook sessions' tool table, the program list, shell.run)
# the shipped trust levels (DECISIONS.md D-519), the shipped model catalogue (DECISIONS.md D-540), and the own loop's preamble to the model (DECISIONS.md D-492), every package's `prompts` folder that exists and engine
# `open`'s plugin and provider presets when that package exists (so the build runs with an optional engine removed, R1, D-509)
# go beside it, where `dist/<package>/src/*.js` finds them as the sources do (DECISIONS.md D-197).
# The sealed workspace copy (`workspace-copy.mjs`, plain JavaScript so its text runs unchanged in the sealed container,
# DECISIONS.md D-228) goes beside the code that reads it.
# The desktop app's screens are compiled for a page, beside their markup, style, design and words (DECISIONS.md D-1004).
# `box/bridge.mjs` and `box/relay.mjs` run inside a sandbox, beside the program they serve (DECISIONS.md D-688).
# `<package>/program` names the engine's program at its exact version, which JUNO Setup fetches or brings (DECISIONS.md D-733).
# `macos/warden.pl` is the first program of a macOS sandbox (DECISIONS.md D-704).
# `juno-anchor-ssh.js` is run by git itself as GIT_SSH, so it is made executable (DECISIONS.md D-208).
# The last step makes everything built writable by its owner only, whatever the umask of whoever runs make: Ubuntu's
# login shell gives 0002, and `juno hook check` rightly refuses a hook client its group could change (DECISIONS.md D-219).
# The very last step writes dist/build-manifest.json (mode 0644): every file JUNO runs from, with its SHA-256. The hook
# service's unit checks it before JUNO starts, so a copy that is not a finished build is refused (DECISIONS.md D-244).
build:
	rm -rf dist
	npx tsc -p tsconfig.build.json
	cp -R packages/mediated/definitions dist/mediated/definitions
	cp -R packages/registry/definitions dist/registry/definitions
	cp -R packages/registry/secrets dist/registry/secrets
	cp -R packages/service/trust dist/service/trust
	cp -R packages/router/models dist/router/models
	for prompts in packages/*/prompts; do cp -R "$$prompts" "dist/$${prompts#packages/}"; done
	if [ -d packages/open ]; then cp -R packages/open/providers dist/open/providers; fi
	if [ -d packages/app ]; then npx tsc -p packages/app/tsconfig.json; cp packages/app/screens/*.html packages/app/screens/*.css dist/app/screens/; cp -R packages/app/design dist/app/design; cp -R packages/app/fonts dist/app/fonts; cp -R packages/app/vendor dist/app/vendor; cp -R packages/app/words dist/app/words; fi
	cp packages/enforcement/src/workspace-copy.mjs dist/enforcement/src/workspace-copy.mjs
	cp packages/platform/src/linux/agent-launcher.mjs dist/platform/src/linux/agent-launcher.mjs
	cp packages/platform/src/box/bridge.mjs packages/platform/src/box/relay.mjs dist/platform/src/box/
	cp packages/platform/src/windows/node-start.mjs dist/platform/src/windows/
	cp packages/platform/src/linux/bwrap.apparmor dist/platform/src/linux/bwrap.apparmor
	for program in packages/*/program; do if [ -d "$$program" ]; then cp -R "$$program" "dist/$${program#packages/}"; fi; done
	cp packages/platform/src/macos/warden.pl dist/platform/src/macos/warden.pl
	cp packages/documents/src/pdf-text.mjs dist/documents/src/pdf-text.mjs
	mkdir -p dist/documents/parts
	cp packages/documents/parts/package.json packages/documents/parts/package-lock.json dist/documents/parts/
	if [ -f packages/reader/pinned.json ]; then mkdir -p dist/reader/parts; cp packages/reader/parts/package.json packages/reader/parts/package-lock.json dist/reader/parts/; cp packages/reader/pinned.json dist/reader/pinned.json; fi
	cp packages/platform/src/linux/agent-launcher.mjs dist/engine/src/agent-launcher.mjs
	chmod 0755 dist/journal/src/juno-anchor-ssh.js
	chmod -R go-w dist
	node tools/write-build-manifest.mjs

# Production dependencies, installed on the host for COPY into images (D-001), writable by their owner only (D-219).
stage:
	rm -rf build/stage
	mkdir -p build/stage
	cp package.json package-lock.json build/stage/
	cd build/stage && npm ci --omit=dev --ignore-scripts --no-audit --no-fund --prefer-offline
	chmod -R go-w build/stage

# The same container suite as the runner's unprivileged user under the rootless runtime (DECISIONS.md D-130,
# D-131). Run it through scripts/rootless/run-verify.sh, never as root. The first step proves the user and the
# runtime are what D-130 requires, including cgroup v2 with systemd, without which rootless Docker ignores the
# D-025 limits; only then do the seal tests run.
verify-rootless:
	@if [ "$$(id -u)" = 0 ]; then echo "verify-rootless: refusing to run as root"; exit 1; fi
	npx vitest run --config vitest.rootless.config.ts
	$(MAKE) containers
	@echo "make verify-rootless: GREEN"

containers: build stage
	$(COMPOSE) --profile anchors build
	npx vitest run --config vitest.containers.config.ts

# §4.3's acceptance in mode C with the real Claude Code binary and a scripted model (build plan Slice 1.5 §4; D-092,
# D-145). Cloud sessions only, never `verify` or CI: the binary is the session's own, mounted read-only, never vendored.
mediated-e2e: build stage
	$(COMPOSE) build runner
	npx vitest run --config vitest.mediated.config.ts

# The evidence run against the real provider (DECISIONS.md D-072, D-073).
# Run from the cloud session only, never by `verify` or CI (D-002).
# Needs the provider key in the runner's environment (docs/evidence/slice-1.1.md).
# The build steps run with the key removed; the smoke run takes it out of its
# own environment before it starts any container.
smoke:
	env -u GROQ_API_KEY $(MAKE) build stage
	env -u GROQ_API_KEY $(COMPOSE) build
	npx vitest run --config vitest.smoke.config.ts

clean:
	rm -rf dist build coverage
