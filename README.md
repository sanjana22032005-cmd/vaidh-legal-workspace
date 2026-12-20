# VAIDH Legal Workspace

Build the frontend of VAIDH, a professional legal document management and collaborative drafting platform. Follow the attached instructions file (VAIDH — Frontend Development Instructions) and treat the three attached spec documents (VAIDH_SYSTEM_ARCHITECTURE_FINAL.md, VAIDH_DATABASE_SCHEMA_FINAL.md, VAIDH_API_CONTRACTS_FINAL.md) as the single source of truth. Do not invent backend functionality, API endpoints, database structures or business rules. Do not create a backend, do not use Supabase/Firebase/Lovable Cloud, no other database, no duplicate auth, no secrets in frontend code. Prepare a typed API integration layer for the existing FastAPI backend, with mock services kept separate from real API services.

Decisions made in this chat:
- Stack: build on Lovable's stack (React + Vite + TanStack Router, TypeScript strict, Tailwind) instead of Next.js, as a client-side-only SPA: no server routes, no server functions, no server-side data fetching. Keep TipTap and PDF.js as specified. Keep features/ and lib/ framework-agnostic so routes are the only framework-specific layer.
- Follow the attached VAIDH_FRONTEND_PLAN.md (approved) for folder structure, design direction and stages.
- Build Stage 1 only now: project setup (TS strict), design system tokens, app shell + sidebar, all routes as skeletons, lib/api (hand-written types from API §3, http wrapper with credentials include, X-CSRF-Token, Idempotency-Key, If-Match, X-Request-Id, error envelope + code registry, VaidhApi contract, mock/real switch via env), mock fixtures from the schema's sample records, login, session bootstrap via GET /auth/me + route guard, logout, dashboard (case list from C1, create case for firm partners via C2), Not Found and permission screens. Do not build the remaining stages yet.
- The API contracts file ends after section 4; sections 5–8 (WebSocket protocol etc.) are missing. Don't invent the WebSocket protocol.
- Invitation link route: /invite?token=…
- Dashboard and user management only use what the API provides (no firm-wide user or activity endpoints).

Before finishing: check TypeScript errors, check the build, ensure navigation works, and ensure screens are consistent with the specifications. Create a premium, professional legal-tech interface (not a generic admin dashboard) with loading, empty, error and success states and confirmation dialogs for important actions.

This project was built with [Lovable](https://lovable.dev).

## Build with Lovable

Continue developing this project in the [Lovable editor](https://lovable.dev/projects/542556a9-0db0-4a5a-ab9b-56563233b224).

- **Ship faster**: describe what you want to build and Lovable handles the code.
- **Stay in sync**: every change made in Lovable is committed straight to this repository.
- **Full ownership**: this code is yours. Push to `main` on GitHub and your changes sync back into Lovable, ready for your next prompt.

## Development

Prefer working locally? You need Node.js and npm — [install with nvm](https://github.com/nvm-sh/nvm#installing-and-updating).

```sh
git clone <this-repository-url>
cd <repository-name>
npm i
npm run dev
```
