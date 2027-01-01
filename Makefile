.PHONY: check check-frontend check-backend

check: check-frontend check-backend

check-frontend:
	cd frontend && pnpm run build

check-backend:
	cd backend && find src vendor -maxdepth 3 -name '*.js' -print0 | xargs -0 -n1 node --check
