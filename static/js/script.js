// 1. Website state and helpers
// Accounts and reservations are stored by Flask, not by the browser.
let cars = [];
let currentUser = null;
let csrf = "";
let selectedCar = null;
let editingId = null;
let managedBooking = null;
let dashboard = { owned: [], shared: [], invitations: [] };
let ready = false;

// Find an HTML element by ID.
function $(id) {
  return document.getElementById(id);
}

// All API requests use the same error handling and CSRF token.
async function api(path, method = "GET", data) {
  const options = { method, headers: { "X-CSRF-Token": csrf } };
  if (data !== undefined) {
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(data);
  }
  let response;
  try {
    response = await fetch(path, options);
  } catch {
    throw new Error("Cannot reach the server. Check that Flask is running.");
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    // A stale session must be refreshed before another private request.
    if (response.status === 401 && path !== "/api/login") {
      currentUser = null;
      clearPrivatePages();
      message("loginMessage", "Your session has ended. Please refresh, then log in again.");
      navigate("login");
    }
    if (response.status === 403) {
      siteMessage("If your session expired, refresh this page before trying again.");
    }
    throw new Error(result.error || `Request failed (${response.status}). Try again.`);
  }
  return result;
}

// textContent displays user-provided text without interpreting it as HTML.
function element(tag, text, className = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}
// Create a button and attach its click action.
function button(text, action, secondary = false) {
  const node = element("button", text, secondary ? "btn secondary" : "btn");
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}
// Format a stored timestamp in the browser’s local timezone.
function dateText(value) {
  return new Date(value).toLocaleString("en-CA", { dateStyle: "medium", timeStyle: "short" });
}
// Update a message or label using plain text.
function message(id, text) { $(id).textContent = text; }
// Display or hide a website-wide status message.
function siteMessage(text) {
  message("siteMessage", text);
  $("siteMessage").hidden = !text;
}

// Disable a submitted form while its request is in progress.
function formHandler(id, messageId, action) {
  // Run the requested form action and display any errors beside the form.
  $(id).addEventListener("submit", async event => {
    event.preventDefault();
    const submit = $(id).querySelector('[type="submit"]');
    submit.disabled = true;
    message(messageId, "");
    try { await action(); }
    catch (error) { message(messageId, error.message); }
    finally { submit.disabled = false; }
  });
}

// 2. Navigation
// A single HTML file contains the pages. Only one is visible at a time.
function showPage(page) {
  if (!ready) return;
  if (["account", "passengers"].includes(page) && !currentUser) page = "login";
  if (page === "details" && !selectedCar) page = "cars";
  if (page === "passengers" && !managedBooking) page = "account";
  if (page === "done" && !$("confirmationText").textContent) page = "account";
  if (page === "account" && !currentUser) page = "login";
  const section = $(page);
  if (!section || !section.classList.contains("page")) page = "home";
  // Keep the address bar consistent when a requested page is unavailable.
  if (location.hash && location.hash !== `#${page}`) history.replaceState(null, "", `#${page}`);
  document.querySelectorAll(".page").forEach(section => section.hidden = section.id !== page);
  $("loginLink").textContent = currentUser ? "Log Out" : "Log In";
  if (page === "account") showBookings();
  window.scrollTo(0, 0);
}
// Change the URL fragment to open a website section.
function navigate(page) {
  if (location.hash !== `#${page}`) location.hash = page;
  else showPage(page);
}
// Handle links that switch between website sections or log out.
document.addEventListener("click", event => {
  const link = event.target.closest("[data-page]");
  if (!link) return;
  event.preventDefault();
  if (!ready) return;
  if (link.id === "loginLink" && currentUser) logout();
  else navigate(link.dataset.page);
});
// Handle the browser Back and Forward buttons.
window.addEventListener("hashchange", () => showPage(location.hash.slice(1) || "home"));

// 3. Browse Cars

// Load a local JPG photo; keep the emoji visible if the file is missing.
function carPicture(car) {
  const box = element("div", car.icon, "car-icon");
  const photo = document.createElement("img");
  photo.className = "car-photo";
  photo.alt = car.name;
  photo.hidden = true;
  // Replace the fallback only after the picture loads successfully.
  photo.addEventListener("load", () => {
    photo.hidden = false;
    box.replaceChildren(photo);
  });
  // A failed image load leaves the original emoji unchanged.
  photo.addEventListener("error", () => photo.remove());
  if (car.image) photo.src = `/static/images/${car.image}`;
  return box;
}

// Return a copy of the cars in the chosen order, without changing the inventory.
function sortedCars(order) {
  const list = [...cars];
  if (order === "price-asc") list.sort((a, b) => a.rate - b.rate);
  else if (order === "price-desc") list.sort((a, b) => b.rate - a.rate);
  else if (order === "seats-asc") list.sort((a, b) => a.seats - b.seats);
  else if (order === "seats-desc") list.sort((a, b) => b.seats - a.seats);
  return list;
}

// Display every car in the selected order and update the result count.
function showCars() {
  const list = sortedCars($("carSort").value);
  $("carGrid").replaceChildren();
  for (const car of list) {
    const card = element("div", "", "card");
    card.append(carPicture(car), element("h3", car.name),
      element("p", `${car.category} · ${car.seats} seats`), element("p", `$${car.rate}/hour`),
      button("View Details", () => chooseCar(car.id)));
    $("carGrid").append(card);
  }
  message("carCount", `${list.length} vehicle(s) found.`);
  if (!list.length) $("carGrid").append(element("p", "No vehicles available."));
}
// Reorder the car cards when the user changes the dropdown.
$("carSort").addEventListener("change", showCars);

// 4. Vehicle details and live price estimate
// Convert a Date to the format used by a datetime-local input.
function inputDate(date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
// Fill the details page for a selected car or existing reservation.
function chooseCar(id, booking = null) {
  selectedCar = cars.find(car => car.id === id);
  if (!selectedCar) return;
  editingId = booking ? booking.id : null;
  message("detailName", selectedCar.name);
  $("detailIcon").replaceChildren(carPicture(selectedCar));
  message("detailCategory", `Category: ${selectedCar.category}`);
  message("detailSeats", `Seats: ${selectedCar.seats}`);
  message("detailRate", `$${selectedCar.rate} per hour`);
  message("bookingTitle", editingId ? "Edit rental times" : "Choose rental times");
  message("reserveButton", editingId ? "Save Changes" : "Reserve");
  message("bookingMessage", "");
  const start = new Date();
  start.setMinutes(0, 0, 0);
  start.setHours(start.getHours() + 1);
  $("startTime").min = inputDate(new Date());
  $("startTime").value = inputDate(booking ? new Date(booking.start) : start);
  $("endTime").value = inputDate(booking ? new Date(booking.end) : new Date(start.getTime() + 7200000));
  updatePrice();
  navigate("details");
}
// Calculate the number of hours between pickup and return.
function rentalHours() {
  return (new Date($("endTime").value) - new Date($("startTime").value)) / 3600000;
}
// Show the estimated rental cost whenever dates change.
function updatePrice() {
  const hours = rentalHours();
  $("endTime").min = $("startTime").value;
  message("estimate", selectedCar && Number.isFinite(hours) && hours > 0
    ? `Estimated total: $${(hours * selectedCar.rate).toFixed(2)} (${hours.toFixed(1)} hours)`
    : "Estimated total: Choose valid rental times");
}
$("startTime").addEventListener("input", updatePrice);
$("endTime").addEventListener("input", updatePrice);

// 5. Create or edit a reservation. Flask rechecks times, price and conflicts.
formHandler("bookingForm", "bookingMessage", async () => {
  if (!currentUser) {
    message("loginMessage", "Log in first, then choose your car again.");
    navigate("login");
    return;
  }
  if (!selectedCar || !Number.isFinite(rentalHours()) || rentalHours() <= 0 ||
      new Date($("startTime").value) <= new Date()) {
    throw new Error("Choose a future start time and a later end time.");
  }
  if (rentalHours() > 30 * 24) throw new Error("The maximum rental is 30 days.");
  // ISO timestamps include timezone information, unlike datetime-local inputs.
  const data = { car_id: selectedCar.id, start: new Date($("startTime").value).toISOString(),
    end: new Date($("endTime").value).toISOString() };
  const booking = await api(editingId ? `/api/bookings/${editingId}` : "/api/bookings",
    editingId ? "PUT" : "POST", data);
  editingId = null;
  message("confirmationText", `${selectedCar.name}, ${dateText(booking.start)} to ${dateText(booking.end)}. Estimated total: $${booking.total.toFixed(2)}.`);
  navigate("done");
});

// 6. Registration and authentication
// Submit a new account to Flask and open the login page on success.
formHandler("signupForm", "signupMessage", async () => {
  const email = $("signupEmail").value.trim();
  const data = { name: $("signupName").value.trim(), email, password: $("signupPassword").value,
    confirmPassword: $("confirmPassword").value };
  if (data.password !== data.confirmPassword) throw new Error("Passwords must match.");
  const result = await api("/api/register", "POST", data);
  $("signupForm").reset();
  $("loginEmail").value = email;
  message("loginMessage", result.message);
  navigate("login");
});
// Check the password on the server and load the signed-in dashboard.
formHandler("loginForm", "loginMessage", async () => {
  const result = await api("/api/login", "POST", { email: $("loginEmail").value,
    password: $("loginPassword").value });
  currentUser = result.user;
  csrf = result.csrf;
  $("loginForm").reset();
  navigate("account");
});
// End the server session and clear private information in the browser.
async function logout() {
  try {
    const result = await api("/api/logout", "POST");
    currentUser = null;
    csrf = result.csrf;
    clearPrivatePages();
    navigate("home");
  } catch (error) { siteMessage(error.message); }
}
$("logoutButton").addEventListener("click", logout);

// Clear private information when a user logs out or their session expires.
function clearPrivatePages() {
  managedBooking = null;
  editingId = null;
  selectedCar = null;
  dashboard = { owned: [], shared: [], invitations: [] };
  for (const id of ["bookingList", "sharedList", "invitationList", "passengerList"]) $(id).replaceChildren();
  for (const id of ["welcomeText", "passengerSummary", "confirmationText", "accountMessage", "passengerMessage"]) message(id, "");
  $("inviteForm").reset();
  $("inviteForm").hidden = false;
}

// 7. Account dashboard and reservation CRUD
// Build one booking card with actions allowed for its role.
function bookingCard(booking, kind) {
  const car = cars.find(item => item.id === booking.car_id);
  const card = element("div", "", "panel booking-item");
  const info = element("div", "");
  info.append(element("h3", car ? car.name : "Vehicle"),
    element("p", `${dateText(booking.start)} – ${dateText(booking.end)}`),
    element("p", `Estimated total: $${booking.total.toFixed(2)} · Driver: ${booking.driver_name}`));
  const actions = element("div", "", "actions");
  if (kind === "owned") {
    info.append(element("p", `${booking.passengers.length} invited or accepted passenger(s)`));
    const future = new Date(booking.start) > new Date();
    if (future) actions.append(button("Edit", () => chooseCar(booking.car_id, booking)),
      button("Cancel", () => cancelBooking(booking.id), true));
    if (future) actions.append(button("Manage Passengers", () => managePassengers(booking), true));
  } else if (kind === "shared") {
    actions.append(button("Leave Ride", () => respond(booking.id, "leave"), true));
  } else {
    if (new Date(booking.start) > new Date()) actions.append(button("Accept", () => respond(booking.id, "accept")));
    actions.append(button("Decline", () => respond(booking.id, "decline"), true));
  }
  card.append(info, actions);
  return card;
}
// Fetch and display the current account’s reservations and invitations.
async function showBookings() {
  const viewer = currentUser;
  if (!viewer) return;
  try {
    const result = await api("/api/bookings");
    // Do not display a late response after the user logs out or changes account.
    if (currentUser !== viewer) return;
    dashboard = result;
    message("welcomeText", `Welcome, ${viewer.name}! (${viewer.email})`);
    for (const [kind, id] of [["owned", "bookingList"], ["shared", "sharedList"], ["invitations", "invitationList"]]) {
      $(id).replaceChildren();
      if (!dashboard[kind].length) $(id).append(element("p", "Nothing here yet."));
      else dashboard[kind].forEach(booking => $(id).append(bookingCard(booking, kind)));
    }
  } catch (error) { message("accountMessage", error.message); }
}
// Reload the dashboard on demand so invitations from other accounts appear.
$("refreshBookings").addEventListener("click", showBookings);

// Ask for confirmation, cancel an owned booking and refresh the dashboard.
async function cancelBooking(id) {
  if (!confirm("Cancel this reservation for everyone?")) return;
  try {
    await api(`/api/bookings/${id}`, "DELETE");
    message("accountMessage", "Reservation cancelled.");
    await showBookings();
  } catch (error) { message("accountMessage", error.message); }
}

// 8. Passenger management: the driver invites registered users by email.
// Open the passenger management page for an owned reservation.
function managePassengers(booking) {
  managedBooking = booking;
  message("passengerMessage", "");
  renderPassengers();
  navigate("passengers");
}
// Display the current passenger roster and remaining capacity.
function renderPassengers() {
  const car = cars.find(item => item.id === managedBooking.car_id);
  message("passengerSummary", `${car.name}: ${managedBooking.passengers.length + 1} of ${car.seats} seats assigned, including the driver.`);
  $("passengerList").replaceChildren();
  const full = managedBooking.passengers.length + 1 >= car.seats;
  $("inviteForm").hidden = full;
  if (full) $("passengerList").append(element("p", "All seats are assigned. Remove a passenger to invite someone else."));
  if (!managedBooking.passengers.length) $("passengerList").append(element("p", "No passengers invited yet."));
  for (const passenger of managedBooking.passengers) {
    const row = element("div", "", "panel booking-item");
    row.append(element("p", `${passenger.name} (${passenger.email}) — ${passenger.status}`),
      button("Remove", () => removePassenger(passenger.user_id), true));
    $("passengerList").append(row);
  }
}
// Send the registered email to Flask and show the updated passenger roster.
formHandler("inviteForm", "passengerMessage", async () => {
  if (!managedBooking) throw new Error("Choose a reservation first.");
  managedBooking = await api(`/api/bookings/${managedBooking.id}/passengers`, "POST",
    { email: $("passengerEmail").value });
  $("inviteForm").reset();
  renderPassengers();
  message("passengerMessage", "Invitation sent. The passenger can accept from their dashboard.");
});
// Remove an invited passenger and display the updated roster.
async function removePassenger(id) {
  try {
    managedBooking = await api(`/api/bookings/${managedBooking.id}/passengers/${id}`, "DELETE");
    renderPassengers();
    message("passengerMessage", "Passenger removed.");
  } catch (error) { message("passengerMessage", error.message); }
}

// 9. Passengers accept, decline or leave a ride from their own account.
// Send the current user’s accept, decline or leave action to Flask.
async function respond(id, action) {
  try {
    await api(`/api/bookings/${id}/invitation`, "PATCH", { action });
    message("accountMessage", "Ride membership updated.");
    await showBookings();
  } catch (error) { message("accountMessage", error.message); }
}

// 10. Start the website. Get the server session and inventory first.
// Load the current session and cars before enabling navigation.
async function startWebsite() {
  try {
    const result = await api("/api/me");
    currentUser = result.user;
    csrf = result.csrf;
    cars = await api("/api/cars");
    ready = true;
    showCars();
    showPage(location.hash.slice(1) || "home");
  } catch (error) { siteMessage(`Could not load the website: ${error.message}. Refresh to retry.`); }
}
startWebsite();
