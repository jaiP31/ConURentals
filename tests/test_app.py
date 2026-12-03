"""Run with: python -m unittest discover -s tests -v
All tests use temporary files, never your real user or booking data.
"""
import shutil
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor

from app import create_app
from storage import read_json


class AppTests(unittest.TestCase):
    # Create temporary data and independent test browser sessions.
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.folder = Path(self.temp.name)
        shutil.copy(Path(__file__).resolve().parents[1] / "data/cars.json", self.folder)
        self.app = create_app({"TESTING": True, "SECRET_KEY": "test-only-key",
                               "DATA_FOLDER": self.folder, "SESSION_COOKIE_SECURE": False})
        self.driver = self.app.test_client()
        self.passenger = self.app.test_client()
        self.other = self.app.test_client()
        self.start = (datetime.now(timezone.utc) + timedelta(days=2)).replace(microsecond=0)
        self.end = self.start + timedelta(hours=3)

    # Send an API request with the client’s current CSRF token.
    def send(self, client, method, path, data=None):
        token = client.get("/api/me").get_json()["csrf"]
        return client.open(path, method=method, json=data, headers={"X-CSRF-Token": token})

    # Register a fictional test account.
    def register(self, client, email, name="Student"):
        return self.send(client, "POST", "/api/register", {"name": name, "email": email,
                        "password": "testpass123", "confirmPassword": "testpass123"})

    # Log in using the specified test credentials.
    def login(self, client, email, password="testpass123"):
        return self.send(client, "POST", "/api/login", {"email": email, "password": password})

    # Register and log in, then return the test user ID.
    def account(self, client, email):
        self.assertEqual(self.register(client, email).status_code, 201)
        response = self.login(client, email)
        self.assertEqual(response.status_code, 200)
        return response.get_json()["user"]["id"]

    # Build a future rental request, including deliberately untrusted fields.
    def times(self, start=None, end=None, car=3):
        return {"car_id": car, "start": (start or self.start).isoformat(),
                "end": (end or self.end).isoformat(), "total": 1, "driver_id": "fake"}

    # Submit a test reservation through the API.
    def book(self, client=None, data=None):
        return self.send(client or self.driver, "POST", "/api/bookings", data or self.times())

    # Reject missing, empty and publicly known example secret keys.
    def test_invalid_secret_key(self):
        for key in [None, "", "replace_with_your_generated_secret_key"]:
            with self.subTest(key=key):
                with self.assertRaises(RuntimeError):
                    create_app({
                        "TESTING": True,
                        "SECRET_KEY": key,
                        "DATA_FOLDER": self.folder
                    })

    # Check public assets, car inventory and guest access restrictions.
    def test_public_frontend_and_inventory(self):
        self.assertEqual(self.driver.get("/").status_code, 200)
        # Close the static file response after checking it.
        with self.driver.get("/static/js/script.js") as response:
            self.assertEqual(response.status_code, 200)
        inventory = self.driver.get("/api/cars").get_json()
        self.assertEqual(len(inventory), 5)
        self.assertEqual([car["image"] for car in inventory],
                         ["corolla.jpg", "pilot.jpg", "ranger.jpg", "prius.jpg", "camry.jpg"])
        self.assertEqual(self.driver.get("/api/bookings").status_code, 401)

    # Check registration, password hashing, login and logout.
    def test_authentication_and_hashes(self):
        self.account(self.driver, "driver@example.com")
        stored = read_json(self.folder, "users.json")[0]
        self.assertNotEqual(stored["password_hash"], "testpass123")
        self.assertNotIn("password_hash", self.driver.get("/api/me").get_json()["user"])
        self.assertEqual(self.register(self.other, "DRIVER@example.com").status_code, 409)
        self.assertEqual(self.login(self.other, "driver@example.com", "wrong").status_code, 401)
        self.assertEqual(self.send(self.driver, "POST", "/api/logout").status_code, 200)
        self.assertEqual(self.driver.get("/api/bookings").status_code, 401)

    # Reject missing CSRF tokens and invalid input.
    def test_invalid_and_csrf(self):
        self.assertEqual(self.driver.post("/api/register", json={}).status_code, 403)
        self.assertEqual(self.send(self.driver, "POST", "/api/register", {"name": []}).status_code, 400)
        self.assertEqual(self.send(self.driver, "POST", "/api/register", {"name": "A", "email": "a@example.com", "password": "short", "confirmPassword": "short"}).status_code, 400)
        self.account(self.driver, "driver@example.com")
        for data in [self.times(end=self.start), self.times(start=datetime.now(timezone.utc)-timedelta(days=1)), {"car_id": []}, {"car_id": 3, "start": "bad"}, self.times(car=999)]:
            self.assertEqual(self.book(data=data).status_code, 400)

    # Check reservation CRUD, trusted prices, conflicts and ownership.
    def test_crud_conflicts_and_ownership(self):
        driver_id = self.account(self.driver, "driver@example.com")
        self.account(self.other, "other@example.com")
        created = self.book()
        self.assertEqual(created.status_code, 201)
        booking = created.get_json()
        path = "/api/bookings/" + booking["id"]
        self.assertEqual(booking["total"], 60)
        self.assertEqual(read_json(self.folder, "bookings.json")[0]["driver_id"], driver_id)
        self.assertEqual(self.book(self.other).status_code, 400)
        # Adjacent intervals are allowed.
        adjacent = self.book(self.other, self.times(self.end, self.end + timedelta(hours=1)))
        self.assertEqual(adjacent.status_code, 201)
        self.assertEqual(self.send(self.other, "PUT", path, self.times()).status_code, 404)
        self.assertEqual(self.send(self.other, "DELETE", path).status_code, 404)
        self.assertEqual(self.send(self.driver, "PUT", path, self.times(end=self.end + timedelta(minutes=30))).status_code, 400)
        edit = self.send(self.driver, "PUT", path, self.times(end=self.end - timedelta(hours=1)))
        self.assertEqual(edit.get_json()["total"], 40)
        self.assertEqual(len(self.driver.get("/api/bookings").get_json()["owned"]), 1)
        self.assertEqual(self.send(self.driver, "DELETE", path).status_code, 200)
        self.assertEqual(self.driver.get("/api/bookings").get_json()["owned"], [])

    # Check invitations, acceptance and driver-only permissions.
    def test_shared_ride_permissions(self):
        self.account(self.driver, "driver@example.com")
        passenger_id = self.account(self.passenger, "passenger@example.com")
        self.account(self.other, "other@example.com")
        booking = self.book().get_json()
        path = "/api/bookings/" + booking["id"]
        self.assertEqual(self.send(self.other, "POST", path + "/passengers", {"email": "passenger@example.com"}).status_code, 404)
        self.assertEqual(self.send(self.driver, "POST", path + "/passengers", {"email": "driver@example.com"}).status_code, 400)
        invite = self.send(self.driver, "POST", path + "/passengers", {"email": "passenger@example.com"})
        self.assertEqual(invite.status_code, 201)
        self.assertEqual(self.send(self.driver, "POST", path + "/passengers", {"email": "passenger@example.com"}).status_code, 400)
        self.assertEqual(len(self.passenger.get("/api/bookings").get_json()["invitations"]), 1)
        self.assertEqual(self.send(self.other, "PATCH", path + "/invitation", {"action": "accept"}).status_code, 404)
        self.assertEqual(self.send(self.passenger, "PATCH", path + "/invitation", {"action": "accept"}).status_code, 200)
        shared = self.passenger.get("/api/bookings").get_json()["shared"]
        self.assertEqual(len(shared), 1)
        self.assertNotIn("passengers", shared[0])
        self.assertEqual(self.send(self.passenger, "DELETE", path).status_code, 404)
        self.assertEqual(self.send(self.passenger, "PUT", path, self.times()).status_code, 404)
        self.assertEqual(self.send(self.passenger, "DELETE", path + "/passengers/" + passenger_id).status_code, 404)
        self.assertEqual(self.send(self.driver, "DELETE", path).status_code, 200)
        self.assertEqual(self.passenger.get("/api/bookings").get_json()["shared"], [])

    # Check seat limits and freeing a seat after declining.
    def test_capacity_and_decline(self):
        self.account(self.driver, "driver@example.com")
        path = "/api/bookings/" + self.book().get_json()["id"]
        for i in range(5):
            client = self.app.test_client()
            email = f"p{i}@example.com"
            self.account(client, email)
            result = self.send(self.driver, "POST", path + "/passengers", {"email": email})
            self.assertEqual(result.status_code, 201 if i < 4 else 400)
            if i == 0:
                first = client
        self.assertEqual(self.send(first, "PATCH", path + "/invitation", {"action": "decline"}).status_code, 200)
        self.assertEqual(self.send(self.driver, "POST", path + "/passengers", {"email": "p4@example.com"}).status_code, 201)

    # Keep accepted passengers on an unchanged ride; reconfirm changed times.
    def test_edit_and_reconfirm(self):
        self.account(self.driver, "driver@example.com")
        self.account(self.passenger, "passenger@example.com")
        path = "/api/bookings/" + self.book().get_json()["id"]
        self.assertEqual(self.send(self.driver, "POST", path + "/passengers",
                                   {"email": "passenger@example.com"}).status_code, 201)
        self.assertEqual(self.send(self.passenger, "PATCH", path + "/invitation",
                                   {"action": "accept"}).status_code, 200)
        unchanged = self.send(self.driver, "PUT", path, self.times()).get_json()
        self.assertEqual(unchanged["passengers"][0]["status"], "accepted")
        changed = self.send(self.driver, "PUT", path,
                            self.times(end=self.end + timedelta(hours=1))).get_json()
        self.assertEqual(changed["passengers"][0]["status"], "pending")
        self.assertEqual(len(self.passenger.get("/api/bookings").get_json()["invitations"]), 1)

    # Ensure simultaneous conflicting requests cannot both succeed.
    def test_concurrent_conflicts(self):
        self.account(self.driver, "driver@example.com")
        self.account(self.other, "other@example.com")
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda client: self.book(client).status_code, [self.driver, self.other]))
        self.assertEqual(sorted(results), [201, 400])


# Run the tests when this file is executed directly.
if __name__ == "__main__":
    unittest.main()
