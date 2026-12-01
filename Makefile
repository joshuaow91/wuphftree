NPM := npm

default: build

# ==============================================================================
#  Setup
# ==============================================================================

# Fresh clones get dependencies automatically before build/run.
# `npm install` also runs postinstall, which downloads the Electron binary
# (electron 42 no longer ships a postinstall hook) and rebuilds node-pty
# against Electron's ABI.
node_modules: package.json
	$(NPM) install
	@touch node_modules

install: ## Install dependencies (Electron binary + native rebuild)
	$(NPM) install

# ==============================================================================
#  Build / Run
# ==============================================================================

build: node_modules ## Build main, preload and renderer bundles into out/
	$(NPM) run build

run: node_modules ## Start the dev server and launch the app
	$(NPM) run dev

preview: node_modules ## Run the built app without the dev server
	$(NPM) run preview

# ==============================================================================
#  Checks
# ==============================================================================

typecheck: node_modules ## Typecheck node + web projects
	$(NPM) run typecheck

format: node_modules ## Format with Prettier
	$(NPM) run format

format-check: node_modules ## Check formatting without writing
	$(NPM) run format:check

check: format-check typecheck ## Everything CI would care about

# ==============================================================================
#  Cleanup
# ==============================================================================

clean: ## Remove build output
	rm -rf out

fresh: ## Reinstall dependencies from scratch
	rm -rf node_modules out
	$(NPM) install

.PHONY: default install build run preview typecheck format format-check check clean fresh
