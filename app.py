"""ConURentals: Flask routes, account security and rental rules."""
import os
import re
import secrets
from datetime import datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP
from functools import wraps
from pathlib import Path
from uuid import uuid4

from dotenv import load_dotenv
from flask import Flask, jsonify, render_template, request, session
from werkzeug.security import check_password_hash, generate_password_hash

from storage import initialize, lock, read_json, write_json


# 1. Application setup and shared helpers

def create_app(config=None):
    """A factory lets the tests use a separate temporary data folder."""
    root = Path(__file__).resolve().parent
    load_dotenv(root / ".env")
    app = Flask(__name__)
    app.config.update(
        SECRET_KEY=os.getenv("SECRET_KEY"),
        DATA_FOLDER=root / "data",
        SESSION_COOKIE_HTTPONLY=True,
        PERMANENT_SESSION_LIFETIME=timedelta(hours=8),
        SESSION_REFRESH_EACH_REQUEST=False,
        SESSION_COOKIE_SAMESITE="Lax",
        SESSION_COOKIE_SECURE=os.getenv("COOKIE_SECURE") == "1",
        MAX_CONTENT_LENGTH=16 * 1024,
    )
    if config:
        app.config.update(config)
    if not app.secret_key or app.secret_key == "replace_with_your_generated_secret_key":
        raise RuntimeError("Set SECRET_KEY in .env before starting the app.")
    folder = app.config["DATA_FOLDER"]
    initialize(folder)

    def read(filename):
        """Read a JSON file from the configured data folder."""
        return read_json(folder, filename)

    def save(filename, records):
        """Save updated records in the configured data folder."""
        write_json(folder, filename, records)

    def error(message, status=400):
        """Return a readable JSON error and HTTP status code."""
        return jsonify(error=message), status

    def body():
        """Read a JSON object safely, or return an empty dictionary."""
        # Missing, malformed or non-object JSON must not crash a route.
        data = request.get_json(silent=True)
        return data if isinstance(data, dict) else {}

    def field(data, key):
        """Return a text field, or an empty string for invalid types."""
        value = data.get(key)
        return value if isinstance(value, str) else ""

    def find(records, record_id):
        """Find one record by its unique ID."""
        return next((item for item in records if item["id"] == record_id), None)

    def public_user(user):
        """Return account details without exposing the password hash."""
        # Never return a password hash to the browser.
        return {key: user[key] for key in ("id", "name", "email")} if user else None

    def current_user():
        """Look up the user identified by the signed session."""
        return find(read("users.json"), session.get("user_id"))

    def login_required(view):
        """Protect a route so only signed-in users can call it."""
        @wraps(view)
        def wrapped(*args, **kwargs):
            """Reject guests before running the protected route."""
            if not current_user():
                return error("Please log in first.", 401)
            return view(*args, **kwargs)
        return wrapped

    def csrf_token():
        """Create or retrieve the session token used to protect form requests."""
        if "csrf" not in session:
            session["csrf"] = secrets.token_hex(32)
        return session["csrf"]

    # A cross-site page cannot read this token or send an authorized mutation.
    @app.before_request
    def check_csrf():
        """Reject API changes that lack a valid session CSRF token."""
        if request.path.startswith("/api/") and request.method not in ("GET", "HEAD", "OPTIONS"):
            expected = session.get("csrf", "")
            supplied = request.headers.get("X-CSRF-Token", "")
            if not expected or not secrets.compare_digest(expected.encode(), supplied.encode()):
                return error("Session expired. Refresh the page and try again.", 403)

    @app.after_request
    def prevent_private_caching(response):
        """Prevent browsers from caching API data and guessing content types."""
        if request.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        return response

    @app.errorhandler(413)
    def too_large(_):
        """Return a JSON error when a request exceeds the size limit."""
        return error("Request is too large.", 413)

    # 2. Public pages and vehicle inventory
    @app.get("/")
    def home():
        """Render the public HTML page using Flask."""
        return render_template("index.html")

    @app.get("/api/cars")
    def cars():
        """Return the sample vehicle inventory as JSON."""
        return jsonify(read("cars.json"))

    # 3. Registration, login and logout
    @app.get("/api/me")
    def me():
        """Return the current user and CSRF token to the frontend."""
        return jsonify(user=public_user(current_user()), csrf=csrf_token())

    @app.post("/api/register")
    def register():
        """Validate a new account, hash its password and save it."""
        data = body()
        name = field(data, "name").strip()
        email = field(data, "email").strip().lower()
        password = field(data, "password")
        if not 1 <= len(name) <= 100:
            return error("Enter a name of 1–100 characters.")
        if len(email) > 254 or not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email):
            return error("Enter a valid email address.")
        if not 8 <= len(password) <= 128:
            return error("Password must contain 8–128 characters.")
        if password != field(data, "confirmPassword"):
            return error("Passwords must match.")
        with lock:
            users = read("users.json")
            if any(user["email"] == email for user in users):
                return error("An account already exists for that email.", 409)
            users.append({"id": uuid4().hex, "name": name, "email": email,
                          "password_hash": generate_password_hash(password)})
            save("users.json", users)
        return jsonify(message="Account created. Log in to continue."), 201

    @app.post("/api/login")
    def login():
        """Check credentials and start a new signed login session."""
        data = body()
        email = field(data, "email").strip().lower()
        password = field(data, "password")
        user = next((u for u in read("users.json") if u["email"] == email), None)
        if not user or not 1 <= len(password) <= 128 or not check_password_hash(user["password_hash"], password):
            return error("Incorrect email or password.", 401)
        session.clear()
        session["user_id"] = user["id"]
        session.permanent = True  # Expire the login after eight hours.
        return jsonify(user=public_user(user), csrf=csrf_token())

    @app.post("/api/logout")
    def logout():
        """Clear the current login and issue a fresh CSRF token."""
        session.clear()
        return jsonify(user=None, csrf=csrf_token())

    # 4. Reservation validation and serialization
    def owned_booking(bookings, booking_id):
        """Find a booking only if the signed-in user is its main driver."""
        booking = find(bookings, booking_id)
        if booking and booking["driver_id"] == session.get("user_id"):
            return booking
        return None

    def parse_time(value):
        """Accept timezone-aware ISO timestamps; store all times in UTC."""
        date = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if date.tzinfo is None:
            raise ValueError("Missing timezone")
        return date.astimezone(timezone.utc)

    def rental_details(data, bookings, car_id, ignore_id=None):
        """Validate times and calculate price from server-side car data."""
        car = find(read("cars.json"), car_id)
        if not car:
            raise ValueError("Vehicle not found.")
        try:
            start = parse_time(field(data, "start"))
            end = parse_time(field(data, "end"))
        except (ValueError, OverflowError):
            raise ValueError("Enter valid pickup and return times.") from None
        if start <= datetime.now(timezone.utc) or end <= start:
            raise ValueError("Choose a future pickup and a later return time.")
        seconds = (end - start).total_seconds()
        if seconds > 30 * 24 * 3600:
            raise ValueError("The maximum rental is 30 days.")
        for booking in bookings:
            if booking["id"] == ignore_id or booking["car_id"] != car_id:
                continue
            # Half-open intervals: a return at 12:00 permits pickup at 12:00.
            if start < parse_time(booking["end"]) and end > parse_time(booking["start"]):
                raise ValueError("This car is already reserved during those hours.")
        total = (Decimal(str(seconds)) * Decimal(str(car["rate"])) / 3600).quantize(
            Decimal("0.01"), rounding=ROUND_HALF_UP)
        return {"car_id": car_id, "start": start.isoformat(), "end": end.isoformat(),
                "total": float(total)}

    def booking_view(booking, viewer_id):
        """Share only necessary ride information; only the driver sees the roster."""
        owner = booking["driver_id"] == viewer_id
        users = read("users.json")
        driver = find(users, booking["driver_id"])
        result = {key: booking[key] for key in ("id", "car_id", "start", "end", "total")}
        result.update(driver_name=driver["name"] if driver else "Driver", role="driver" if owner else "passenger")
        if owner:
            result["passengers"] = []
            for passenger in booking["passengers"]:
                person = find(users, passenger["user_id"])
                if person:
                    result["passengers"].append({
                        "user_id": person["id"], "status": passenger["status"],
                        "name": person["name"], "email": person["email"]
                    })
        return result

    # 5. Create, read, update and delete owned reservations
    @app.post("/api/bookings")
    @login_required
    def create_booking():
        """Validate and save a new reservation for the current driver."""
        data = body()
        car_id = data.get("car_id")
        if type(car_id) is not int:
            return error("Choose a valid vehicle.")
        with lock:
            bookings = read("bookings.json")
            try:
                details = rental_details(data, bookings, car_id)
            except ValueError as exc:
                return error(str(exc))
            booking = {"id": uuid4().hex, "driver_id": session["user_id"],
                       "passengers": [], **details}
            bookings.append(booking)
            save("bookings.json", bookings)
            return jsonify(booking_view(booking, session["user_id"])), 201

    @app.get("/api/bookings")
    @login_required
    def list_bookings():
        """Return owned bookings, accepted rides and pending invitations."""
        user_id = session["user_id"]
        owned, shared, invitations = [], [], []
        for booking in read("bookings.json"):
            if booking["driver_id"] == user_id:
                owned.append(booking_view(booking, user_id))
            else:
                member = next((p for p in booking["passengers"] if p["user_id"] == user_id), None)
                if member and member["status"] == "accepted":
                    shared.append(booking_view(booking, user_id))
                elif member and member["status"] == "pending":
                    invitations.append(booking_view(booking, user_id))
        return jsonify(owned=owned, shared=shared, invitations=invitations)

    @app.put("/api/bookings/<booking_id>")
    @login_required
    def update_booking(booking_id):
        """Allow the driver to change future rental times and recalculate price."""
        with lock:
            bookings = read("bookings.json")
            booking = owned_booking(bookings, booking_id)
            if not booking:
                return error("Reservation not found.", 404)
            if parse_time(booking["start"]) <= datetime.now(timezone.utc):
                return error("A rental that has started cannot be edited.")
            try:
                details = rental_details(body(), bookings, booking["car_id"], booking_id)
            except ValueError as exc:
                return error(str(exc))
            # Passengers must reconfirm only when the rental times change.
            changed = booking["start"] != details["start"] or booking["end"] != details["end"]
            booking.update(details)
            if changed:
                for passenger in booking["passengers"]:
                    passenger["status"] = "pending"
            save("bookings.json", bookings)
            return jsonify(booking_view(booking, session["user_id"]))

    @app.delete("/api/bookings/<booking_id>")
    @login_required
    def cancel_booking(booking_id):
        """Allow only the driver to cancel a future booking."""
        with lock:
            bookings = read("bookings.json")
            booking = owned_booking(bookings, booking_id)
            if not booking:
                return error("Reservation not found.", 404)
            if parse_time(booking["start"]) <= datetime.now(timezone.utc):
                return error("A rental that has started cannot be cancelled.")
            bookings.remove(booking)
            save("bookings.json", bookings)
        return jsonify(message="Reservation cancelled.")

    # 6. Shared reservations: driver invitations and passenger responses
    @app.post("/api/bookings/<booking_id>/passengers")
    @login_required
    def invite(booking_id):
        """Invite a registered passenger after checking ownership and seating capacity."""
        email = field(body(), "email").strip().lower()
        with lock:
            bookings = read("bookings.json")
            booking = owned_booking(bookings, booking_id)
            if not booking:
                return error("Reservation not found.", 404)
            if parse_time(booking["start"]) <= datetime.now(timezone.utc):
                return error("This rental has already started.")
            user = next((u for u in read("users.json") if u["email"] == email), None)
            if not user:
                return error("No registered account found for that email.")
            if user["id"] == session["user_id"] or any(p["user_id"] == user["id"] for p in booking["passengers"]):
                return error("That person is already part of this reservation.")
            car = find(read("cars.json"), booking["car_id"])
            if len(booking["passengers"]) + 1 >= car["seats"]:
                return error("All vehicle seats are already assigned.")
            booking["passengers"].append({"user_id": user["id"], "status": "pending"})
            save("bookings.json", bookings)
            return jsonify(booking_view(booking, session["user_id"])), 201

    @app.delete("/api/bookings/<booking_id>/passengers/<user_id>")
    @login_required
    def remove_passenger(booking_id, user_id):
        """Allow the main driver to remove a passenger before pickup."""
        with lock:
            bookings = read("bookings.json")
            booking = owned_booking(bookings, booking_id)
            if not booking:
                return error("Reservation not found.", 404)
            if parse_time(booking["start"]) <= datetime.now(timezone.utc):
                return error("This rental has already started.")
            booking["passengers"] = [p for p in booking["passengers"] if p["user_id"] != user_id]
            save("bookings.json", bookings)
            return jsonify(booking_view(booking, session["user_id"]))

    @app.patch("/api/bookings/<booking_id>/invitation")
    @login_required
    def respond(booking_id):
        """Let the invited account accept, decline or leave its own ride."""
        action = field(body(), "action")
        if action not in ("accept", "decline", "leave"):
            return error("Choose accept, decline or leave.")
        with lock:
            bookings = read("bookings.json")
            booking = find(bookings, booking_id)
            if not booking:
                return error("Invitation or shared ride not found.", 404)
            member = next((p for p in booking["passengers"] if p["user_id"] == session["user_id"]), None)
            if not member:
                return error("Invitation or shared ride not found.", 404)
            if action == "accept":
                if member["status"] != "pending" or parse_time(booking["start"]) <= datetime.now(timezone.utc):
                    return error("This invitation can no longer be accepted.")
                member["status"] = "accepted"
            elif ((action == "decline" and member["status"] == "pending")
                  or (action == "leave" and member["status"] == "accepted")):
                booking["passengers"].remove(member)
            else:
                return error("That action is not available for this ride.")
            save("bookings.json", bookings)
        return jsonify(message="Ride membership updated.")

    return app


# Local development server. Debug mode is off; deploy with one WSGI worker.
if __name__ == "__main__":
    create_app().run(debug=False)
