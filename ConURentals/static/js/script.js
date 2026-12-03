// ==================================================
// 1. Sample car data
// ==================================================

// Each car has an ID, name, category, seats, and hourly rate (CAD).
const cars = [
  { id: 1, name: "Toyota Corolla", category: "Compact", seats: 5, rate: 12, icon: "🚗" },
  { id: 2, name: "Honda Pilot", category: "7-Seater", seats: 7, rate: 22, icon: "🚙" },
  { id: 3, name: "Ford Ranger", category: "Pickup", seats: 5, rate: 20, icon: "🛻" },
  { id: 4, name: "Toyota Prius", category: "Eco-Friendly", seats: 5, rate: 14, icon: "🚘" },
  { id: 5, name: "Toyota Camry", category: "Long-Range", seats: 5, rate: 18, icon: "🚗" }
];

// Remember which car the user is looking at.
let selectedCar = cars[0];


// ==================================================
// 2. Helper functions
// ==================================================

// Shortcut: $("home") finds the HTML element with id="home".
const $ = id => document.getElementById(id);

// Save and load demo information from this browser.
const read = key => JSON.parse(localStorage.getItem(key) || "[]");
const save = (key, value) => localStorage.setItem(key, JSON.stringify(value));

// The email of the demo user who is logged in right now.
const currentEmail = () => sessionStorage.getItem("conu_login");

// Make dates easier to read in confirmations and booking history.
const dateText = value => new Date(value).toLocaleString("en-CA", {
  dateStyle: "medium", timeStyle: "short"
});


// ==================================================
// 3. Navigation
// ==================================================

// We use one HTML file, so switching pages means showing one section.
function showPage(page) {
  // My Bookings should open the login page if nobody is signed in.
  if (page === "account" && !currentEmail()) page = "login";
  if (!$(page)) page = "home";

  // Hide all pages, then show the chosen page.
  document.querySelectorAll(".page").forEach(section => section.hidden = true);
  $(page).hidden = false;

  if (page === "account") showBookings();

  // Change the navbar link depending on login status.
  $("loginLink").textContent = currentEmail() ? "Log Out" : "Log In";
  window.scrollTo(0, 0);
}

// Listen for clicks on links with data-page="...".
document.addEventListener("click", event => {
  const link = event.target.closest("[data-page]");
  if (!link) return;
  event.preventDefault();

  // The login link becomes a logout link after signing in.
  if (link.id === "loginLink" && currentEmail()) {
    logout();
    return;
  }

  location.hash = link.dataset.page;
  showPage(link.dataset.page);
});

// Also support the browser's Back/Forward buttons.
window.addEventListener("hashchange", () => {
  showPage(location.hash.slice(1) || "home");
});


// ==================================================
// 4. Browse cars page
// ==================================================

// Display all cars, or only cars in the selected category.
function showCars() {
  const category = $("categoryFilter").value;
  const list = cars.filter(car => category === "All" || car.category === category);

  // Build one simple HTML card for each matching car.
  $("carGrid").innerHTML = list.map(car => `
    <div class="card">
      <div class="car-icon">${car.icon}</div>
      <h3>${car.name}</h3>
      <p>${car.category} · ${car.seats} seats</p>
      <p><strong>$${car.rate}/hour</strong></p>
      <button class="btn" data-car="${car.id}">View Details</button>
    </div>
  `).join("");
}

// Update the car cards when a category is picked.
$("categoryFilter").addEventListener("change", showCars);

// Open the details page for the clicked car.
$("carGrid").addEventListener("click", event => {
  const button = event.target.closest("[data-car]");
  if (button) chooseCar(Number(button.dataset.car));
});


// ==================================================
// 5. Car details and estimates page
// ==================================================

// Convert a Date into the format required by a datetime-local input.
function inputDate(date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString().slice(0, 16);
}

// Fill the details page with information about the chosen car.
function chooseCar(id) {
  selectedCar = cars.find(car => car.id === id);
  if (!selectedCar) return;

  $("detailName").textContent = selectedCar.name;
  $("detailIcon").textContent = selectedCar.icon;
  $("detailCategory").textContent = `Category: ${selectedCar.category}`;
  $("detailSeats").textContent = `Seats: ${selectedCar.seats}`;
  $("detailRate").textContent = `$${selectedCar.rate} per hour`;
  $("bookingMessage").textContent = "";

  // Give the user a starting example: next hour for two hours.
  const start = new Date();
  start.setMinutes(0, 0, 0);
  start.setHours(start.getHours() + 1);
  $("startTime").value = inputDate(start);
  $("endTime").value = inputDate(new Date(start.getTime() + 2 * 3600000));

  updatePrice();
  location.hash = "details";
  showPage("details");
}

// Subtract the dates and convert milliseconds into hours.
function rentalHours() {
  return (new Date($("endTime").value) - new Date($("startTime").value)) / 3600000;
}

// Calculate estimated price = number of hours x hourly rate.
function updatePrice() {
  const hours = rentalHours();
  $("estimate").textContent = hours > 0 && Number.isFinite(hours)
    ? `Estimated total: $${(hours * selectedCar.rate).toFixed(2)} (${hours.toFixed(1)} hours)`
    : "Estimated total: Choose valid rental times";
}

// Recalculate immediately when the user changes either date/time.
$("startTime").addEventListener("input", updatePrice);
$("endTime").addEventListener("input", updatePrice);


// ==================================================
// 6. Reserve car
// ==================================================

$("bookingForm").addEventListener("submit", event => {
  event.preventDefault(); // Stay on this page instead of reloading.

  const start = $("startTime").value;
  const end = $("endTime").value;
  const hours = rentalHours();

  // The rental must start in the future and end after it starts.
  if (!start || !end || hours <= 0 || !Number.isFinite(hours) || new Date(start) < new Date()) {
    $("bookingMessage").textContent = "Choose a future start time and a later end time.";
    return;
  }

  // Ask visitors to log in before making a demo booking.
  if (!currentEmail()) {
    $("loginMessage").textContent = "Log in first, then select your car again.";
    location.hash = "login";
    showPage("login");
    return;
  }

  const bookings = read("conu_bookings");

  // Check whether this car already has overlapping hours in THIS browser.
  // A real rental website would do this check on a server.
  const taken = bookings.some(booking =>
    booking.carId === selectedCar.id &&
    new Date(start) < new Date(booking.end) &&
    new Date(end) > new Date(booking.start)
  );

  if (taken) {
    $("bookingMessage").textContent = "This car already has a demo booking during those hours.";
    return;
  }

  // Save the reservation and show a confirmation screen.
  bookings.push({
    id: Date.now(),
    email: currentEmail(),
    carId: selectedCar.id,
    start,
    end,
    total: hours * selectedCar.rate
  });
  save("conu_bookings", bookings);

  $("confirmationText").textContent =
    `${selectedCar.name}, ${dateText(start)} to ${dateText(end)}. ` +
    `Estimated total: $${(hours * selectedCar.rate).toFixed(2)}.`;
  location.hash = "done";
  showPage("done");
});


// ==================================================
// 7. Sign up page
// ==================================================

$("signupForm").addEventListener("submit", event => {
  event.preventDefault();

  const name = $("signupName").value.trim();
  const email = $("signupEmail").value.trim().toLowerCase();
  const password = $("signupPassword").value;
  const message = $("signupMessage");

  // HTML checks required fields; JavaScript checks matching passwords.
  if (!name || password !== $("confirmPassword").value) {
    message.textContent = "Check your name and make sure the passwords match.";
    return;
  }

  const users = read("conu_users");
  if (users.some(user => user.email === email)) {
    message.textContent = "That demo email is already registered.";
    return;
  }

  // Store only name and email. Never save demo passwords here.
  users.push({ name, email });
  save("conu_users", users);

  // Send the new user to the login page.
  $("signupForm").reset();
  $("loginEmail").value = email;
  $("loginMessage").textContent = "Demo account created. Any nonempty password will work here.";
  location.hash = "login";
  showPage("login");
});


// ==================================================
// 8. Login / logout page
// ==================================================

$("loginForm").addEventListener("submit", event => {
  event.preventDefault();

  const email = $("loginEmail").value.trim().toLowerCase();
  const user = read("conu_users").find(person => person.email === email);

  if (!user) {
    $("loginMessage").textContent = "No demo account found. Sign up first.";
    return;
  }

  // This is NOT secure authentication: passwords are not verified.
  // We simply remember the email for this browser tab's session.
  sessionStorage.setItem("conu_login", email);
  $("loginForm").reset();
  $("loginMessage").textContent = "";
  location.hash = "account";
  showPage("account");
});

// Forget the signed-in email to log out of the demo account.
function logout() {
  sessionStorage.removeItem("conu_login");
  location.hash = "home";
  showPage("home");
}

$("logoutButton").addEventListener("click", logout);


// ==================================================
// 9. My bookings page
// ==================================================

// Show only reservations belonging to the signed-in demo email.
function showBookings() {
  const user = read("conu_users").find(person => person.email === currentEmail());
  $("welcomeText").textContent = user ? `Welcome, ${user.name}!` : "";

  const bookings = read("conu_bookings").filter(booking => booking.email === currentEmail());
  $("bookingList").innerHTML = bookings.length ? bookings.map(booking => {
    const car = cars.find(item => item.id === booking.carId);
    return `<div class="panel booking-item">
      <div>
        <h3>${car.name}</h3>
        <p>${dateText(booking.start)} – ${dateText(booking.end)}</p>
        <p>Estimated total: $${booking.total.toFixed(2)} · Demo booking</p>
      </div>
      <button class="btn secondary" data-cancel="${booking.id}">Cancel</button>
    </div>`;
  }).join("") : "<p>No demo bookings yet. Browse cars to add one.</p>";
}

// Cancel the reservation clicked in My Bookings.
$("bookingList").addEventListener("click", event => {
  const button = event.target.closest("[data-cancel]");
  if (!button) return;

  const id = Number(button.dataset.cancel);
  // Do not remove another demo account's booking.
  const remaining = read("conu_bookings").filter(booking =>
    booking.id !== id || booking.email !== currentEmail()
  );
  save("conu_bookings", remaining);
  showBookings();
});


// ==================================================
// 10. Start the website
// ==================================================

showCars(); // Display sample cars when the website first opens.
showPage(location.hash.slice(1) || "home"); // Show Home, or the URL's chosen page.