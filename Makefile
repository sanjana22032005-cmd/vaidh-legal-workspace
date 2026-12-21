.PHONY: up down setup migrate seed reset test lint run

COMPOSE ?= docker compose
PYTHON ?= python

ifeq ($(OS),Windows_NT)
  VENV_BIN := .venv/Scripts
else
  VENV_BIN := .venv/bin
endif

up:
	$(COMPOSE) up -d --wait

down:
	$(COMPOSE) down

setup:
	cd backend && $(PYTHON) -m venv .venv
	cd backend && $(VENV_BIN)/pip install -r requirements.txt
	$(COMPOSE) up -d --wait
	cd backend && $(VENV_BIN)/alembic upgrade head

migrate:
	cd backend && $(VENV_BIN)/alembic upgrade head

seed:
	cd backend && $(VENV_BIN)/python -m scripts.seed

reset:
	cd backend && $(VENV_BIN)/python -m scripts.reset

test:
	cd backend && $(VENV_BIN)/pytest -v

lint:
	cd backend && $(VENV_BIN)/ruff check app scripts tests

run:
	cd backend && $(VENV_BIN)/uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 1 --reload
