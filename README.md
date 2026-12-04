# ConURentals

## Project Overview

ConURentals is a student-focused car rental website. Concordia students can reserve cars by the hour for errands, moving and trips, and invite other registered users to join their rides.

## Team Members

- Jai Patel (40317600) — Individual project

## Technology Stack

- Frontend: HTML, CSS and JavaScript
- Backend: Python and Flask (with Werkzeug and python-dotenv)
- Data storage: JSON files
- Version control: Git and GitHub

## Main Features

- Browse five vehicles and sort by price or seating capacity.
- Register, log in and log out securely.
- Calculate rental prices as rental times change.
- Create, view, edit and cancel reservations.
- Prevent overlapping bookings for the same vehicle.
- Invite passengers, accept or decline invitations, and manage shared rides within seating limits.
- View the pickup address, Google Maps and directions in the bookings dashboard.
- Use the website on desktop or mobile devices.

## Project Structure

```text
ConURentals/
├── app.py                # Flask backend
├── storage.py            # JSON file management
├── requirements.txt     # Python dependencies
├── .env.example         # Configuration template
├── .gitignore           # Files excluded from Git
├── README.md            # This file
├── templates/
│   └── index.html       # Website structure
├── static/
│   ├── css/style.css    # Website styling
│   ├── js/script.js     # Website interactions
│   └── images/          # Car photos and image credits
├── data/
│   └── cars.json        # Vehicle inventory
└── tests/
    └── test_app.py      # Automated tests
```

## Installation and Setup

Download the project ZIP from GitHub, extract it, and open the folder in VS Code.

### 1. Create and activate a virtual environment

```powershell
python -m venv .venv
.venv\Scripts\Activate.ps1
```

### 2. Install the required packages

```powershell
python -m pip install -r requirements.txt
```

### 3. Generate a secret key and create the `.env` file

```powershell
$key = python -c "import secrets; print(secrets.token_hex(32))"
Set-Content -Path .env -Value "SECRET_KEY=$key`nCOOKIE_SECURE=0"
```

These setup steps are only required once. Keep the `.env` file private.

## Running the Application

```bash
python app.py
```

Open [http://127.0.0.1:5000](http://127.0.0.1:5000). In Codespaces, open port 5000 from the Ports tab. Keep the terminal running and press `Ctrl+C` to stop Flask.

## Automated Testing

```bash
python -m unittest discover -s tests -v
```

The nine tests check authentication, reservation management, double bookings, passenger permissions, capacity limits and security. They use temporary files and do not change existing accounts or reservations.

## Data Storage

- `cars.json`: Vehicle details, hourly rates and seating capacities.
- `users.json`: User IDs, names, emails and hashed passwords.
- `bookings.json`: Reservation details, driver IDs, passengers and invitation statuses.

The last two files are created automatically and excluded from GitHub to protect private data.

## Security Features

- Hashed passwords and signed Flask sessions.
- Server-side validation of rental times, prices and seating capacity.
- Ownership and invitation checks to prevent unauthorized access.
- CSRF tokens and safe display of user input to reduce XSS risk.
- File locking and safe JSON writes to prevent conflicting reservations and partial writes.
- Secret key stored outside the source code; debug mode disabled.

## Limitations

I was unable to fully implement a feature that allows users to see if a car is reseved by other users. While double booking is prevented, 
users are only notified that a car is unavailble when they try to make a reservation during a time that it is reserved by others.

## Image References

The five JPEG car photos are stored in `static/images/`. Their sources are listed in [Image_Sources.md](static/images/Image_Sources.md). Google Maps is used to display the pickup location and requires an internet connection.
