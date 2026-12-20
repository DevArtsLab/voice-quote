.PHONY: check check-frontend check-backend

check: check-frontend check-backend

check-frontend:
	cd frontend && pnpm run build

check-backend:
	cd backend && find src -name '*.js' -maxdepth 1 -print0 | xargs -0 -n1 node --check
