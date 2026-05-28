.PHONY: build rebuild dev-backend dev-ui clean

build:
	scripts/build-images.sh

rebuild:
	scripts/build-images.sh --no-cache

dev-backend:
	cd backend && uvicorn main:app --reload --port 8001

dev-ui:
	cd systemcraftUI-v2 && npm run dev

clean:
	docker rm -f $$(docker ps -aq --filter 'name=sc_' 2>/dev/null) 2>/dev/null; echo 'done'
