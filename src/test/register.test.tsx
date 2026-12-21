import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { evaluatePassword } from "@/features/auth/validation";
import { RegisterForm } from "@/features/auth/RegisterForm";
import { api } from "@/lib/api";
import { ApiError } from "@/lib/api/errors";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children, ...rest }: { to: string; children: React.ReactNode }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("@/features/auth/session", () => ({
  useSession: () => ({ refresh: vi.fn() }),
}));

describe("evaluatePassword", () => {
  it("scores weak, fair, good, and strong passwords matching server rules", () => {
    expect(evaluatePassword("").valid).toBe(false);
    expect(evaluatePassword("short1A").valid).toBe(false);
    expect(evaluatePassword("nouppercase123").valid).toBe(false);
    expect(evaluatePassword("NoDigitsHere").valid).toBe(false);
    expect(evaluatePassword("ValidPass12").valid).toBe(true);
    expect(evaluatePassword("ValidPass12").label).toBe("Good");
    expect(evaluatePassword("ValidPass!2026").valid).toBe(true);
    expect(evaluatePassword("ValidPass!2026").label).toBe("Strong");
  });
});

describe("RegisterForm", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("validates fields client-side before sending a request", () => {
    const spy = vi.spyOn(api.auth, "register");
    render(<RegisterForm onRegisteredWithGoogle={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: /create account/i }));
    expect(screen.getByText(/enter your full name/i)).toBeInTheDocument();
    expect(screen.getByText(/enter your work email address/i)).toBeInTheDocument();
    expect(screen.getByText(/enter a password/i)).toBeInTheDocument();
    expect(spy).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/full name/i), {
      target: { value: "Ananya Sharma" },
    });
    fireEvent.change(screen.getByLabelText(/work email/i), {
      target: { value: "bad-email" },
    });
    fireEvent.change(screen.getByLabelText(/^password$/i), {
      target: { value: "ValidPass12" },
    });
    fireEvent.change(screen.getByLabelText(/confirm password/i), {
      target: { value: "Different12" },
    });
    fireEvent.click(screen.getByRole("button", { name: /create account/i }));

    expect(screen.getByText(/enter a complete email address/i)).toBeInTheDocument();
    expect(screen.getByText(/passwords do not match/i)).toBeInTheDocument();
    expect(spy).not.toHaveBeenCalled();
  });

  it("submits valid registration and displays success with Proceed to Sign In link", async () => {
    vi.spyOn(api.auth, "register").mockResolvedValue({
      user: { id: "u-1", display_name: "Ananya Sharma", email: "ananya@example.com" },
      firm: { id: "f-1", name: "Ananya Sharma's Workspace", firm_role: "guest" },
      activation_required: false,
      message: "Your account has been created. You can now sign in with your email and password.",
    });
    render(<RegisterForm onRegisteredWithGoogle={vi.fn()} />);

    fireEvent.change(screen.getByLabelText(/full name/i), {
      target: { value: "Ananya Sharma" },
    });
    fireEvent.change(screen.getByLabelText(/work email/i), {
      target: { value: "ananya@example.com" },
    });
    fireEvent.change(screen.getByLabelText(/^password$/i), {
      target: { value: "ValidPass!2026" },
    });
    fireEvent.change(screen.getByLabelText(/confirm password/i), {
      target: { value: "ValidPass!2026" },
    });
    fireEvent.click(screen.getByRole("button", { name: /create account/i }));

    await waitFor(() => {
      expect(screen.getByText(/account created/i)).toBeInTheDocument();
    });
    expect(screen.getByRole("link", { name: /proceed to sign in/i })).toHaveAttribute(
      "href",
      "/login",
    );
  });

  it("shows clear message for duplicate email error", async () => {
    vi.spyOn(api.auth, "register").mockRejectedValue(
      new ApiError({
        status: 409,
        code: "email_already_registered",
        message: "Duplicate",
        requestId: "req-1",
      }),
    );
    render(<RegisterForm onRegisteredWithGoogle={vi.fn()} />);

    fireEvent.change(screen.getByLabelText(/full name/i), {
      target: { value: "Ananya Sharma" },
    });
    fireEvent.change(screen.getByLabelText(/work email/i), {
      target: { value: "dup@example.com" },
    });
    fireEvent.change(screen.getByLabelText(/^password$/i), {
      target: { value: "ValidPass!2026" },
    });
    fireEvent.change(screen.getByLabelText(/confirm password/i), {
      target: { value: "ValidPass!2026" },
    });
    fireEvent.click(screen.getByRole("button", { name: /create account/i }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(/already exists/i);
    });
  });

  it("shows Google registration success screen when googleRegistered=true", () => {
    render(<RegisterForm onRegisteredWithGoogle={vi.fn()} googleRegistered />);
    expect(screen.getByText(/account created/i)).toBeInTheDocument();
    expect(screen.getByText(/with google/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /proceed to sign in/i })).toBeInTheDocument();
  });
});
