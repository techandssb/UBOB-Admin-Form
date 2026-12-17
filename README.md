# Digital Signage Admin Form

A web-based administration dashboard for managing digital signage outlets, screen configurations, media assignments, and system-wide settings.

The Admin Form provides a central interface for monitoring outlet connectivity and maintaining the configuration data used by the digital signage applications.

---

## Table of Contents

- [Overview](#overview)
- [Features](#features)
- [Architecture](#architecture)
- [Technology Stack](#technology-stack)
- [Core Data](#core-data)
- [API Overview](#api-overview)
- [Frontend Setup](#frontend-setup)
- [Backend Setup](#backend-setup)
- [Environment Configuration](#environment-configuration)
- [Deployment Notes](#deployment-notes)
- [Operational Notes and Limitations](#operational-notes-and-limitations)
- [Security Checklist](#security-checklist)

---

## Overview

The Admin Form is the administration interface for the digital signage system. It communicates with a Python backend through HTTP APIs. The backend handles database operations and AWS integrations; the frontend does not connect directly to PostgreSQL or Amazon S3.

The application currently provides the following management areas:

1. **Outlet Dashboard** — view registered outlets and their connection status.
2. **Outlet Screen Configuration** — create, view, update, and delete screen configurations associated with outlets.
3. **Media Library** — view the media indexed from the configured S3 location.
4. **System Configuration** — view and update system timing values, and manage configuration fields.

The application is intended for authorized administrators and operational staff.

## Features

### 1. Admin Authentication

- Admin login through the backend API.
- Admin token stored by the frontend in browser `localStorage` under `admin_token`.
- Authentication check endpoint for validating an admin session.
- Logout action.

### 2. Outlet Dashboard

The Outlet Dashboard retrieves outlet records from the backend and displays their current information, including outlet identity, location, connection status, and last heartbeat time.

**Connection status behaviour:**

- Outlet devices report their status through the heartbeat endpoint.
- Each heartbeat updates the outlet's `last_seen` timestamp.
- An outlet is considered inactive when its last heartbeat is older than the configured inactivity threshold. The current job uses a five-minute threshold.
- The dashboard can request a status refresh manually or through its five-minute automatic refresh timer.
- The refresh endpoint checks for stale online outlets, marks them offline, and returns the latest outlet records.

The automatic refresh is initiated by the dashboard while it is open. It is not a continuously running background process.

### 3. Outlet Screen Configuration

The Outlet Screen Configuration feature manages the screen records associated with registered outlets.

A screen configuration can include:

- Outlet reference (`outlet_uid`)
- Screen type (`Signage` or `Media Player`)
- Batch number (for Media Player configurations)
- Tier
- Orientation (`Portrait` or `Landscape`)
- Assigned media reference
- Playback frequency
- Schedule start and end values

Supported playback frequencies:

| Frequency | Behaviour |
|---|---|
| `Evergreen` | No schedule boundaries; the media is available throughout the day. |
| `Daily` | Repeats at the configured time of day. |
| `LTO` | Runs within a specified calendar date and time range. |

The current Daily implementation stores time-of-day values using a sentinel date in timestamp fields and an explicit Malaysia timezone offset (`+08:00`). Evergreen configurations use `NULL` schedule boundaries.

### 4. Media Library

The Media Library displays the media indexed from the configured Amazon S3 bucket and prefix.

- S3 is the source of truth for the media files.
- The `media_library` database table stores metadata used by the Admin Form and screen configuration features.
- Refreshing the Media Library synchronizes the database index with the configured S3 location.
- The Admin Form is read-only for media files. Uploading and deleting media are handled outside this dashboard by the authorized operational process.

The default S3 prefix used by the current implementation is `Global/`.

### 5. System Configuration

The System Configuration screen reads values from the `system_config` table.

Current configuration fields include:

- `image_display_duration`
- `fade_duration`
- `state_interval`
- `outlet_image_flip_interval`
- `version_check`
- `refresh_status`

The configuration UI supports:

- Reading the current configuration values.
- Updating an existing field value.
- Adding a configuration column.
- Deleting a configuration column when it is not protected by the backend.

Configuration values are stored as milliseconds. The frontend displays and accepts values in `HH:MM:SS` format and converts them to milliseconds before sending updates to the backend.

Examples:

| Stored value | Display value |
|---:|---:|
| `5000` ms | `00:00:05` |
| `300000` ms | `00:05:00` |
| `18000000` ms | `05:00:00` |

The current display format has one-second precision. Values below one second display as `00:00:00`; editing and saving such a value through the UI will not preserve sub-second precision. The backend currently protects the six listed core fields from deletion.

---

## Architecture

```text
+-----------------------------+
| Browser                     |
| React + TypeScript Admin UI |
+--------------+--------------+
               |
               | HTTPS / JSON
               v
+-----------------------------+
| Amazon API Gateway           |
+--------------+--------------+
               |
               v
+-----------------------------+
| AWS Lambda                   |
| Python / Flask API           |
| Controllers                  |
| Services                     |
| Models                       |
+-------+---------------------+
        |                  |
        |                  | S3 list / media sync
        v                  v
+---------------+    +------------------+
| PostgreSQL    |    | Amazon S3        |
| Application   |    | Media files      |
| data/config   |    | Global/ prefix   |
+---------------+    +------------------+
```

### Backend layers

The backend follows a layered structure:

- **Controllers** define HTTP routes, validate request input, and return HTTP responses.
- **Services** coordinate application operations and perform business-level validation.
- **Models** execute database queries and interact with external infrastructure such as S3.
- **Jobs** contain operational tasks such as detecting inactive outlets.
- **Utilities** contain shared functionality such as authentication helpers and decorators.

The frontend calls the backend API. It must not connect directly to PostgreSQL or access the S3 bucket using database or AWS credentials.

## Technology Stack

| Area | Technology |
|---|---|
| Frontend | React, TypeScript, CSS |
| Frontend API communication | Fetch API over HTTPS |
| Backend | Python, Flask |
| Database access | PostgreSQL, psycopg2 |
| AWS compute | AWS Lambda |
| API hosting | Amazon API Gateway |
| Media storage | Amazon S3 |
| AWS SDK | boto3 |
| Secret storage | AWS Secrets Manager where configured |
| Static frontend hosting | Amazon CloudFront (current deployment) |

---

## Core Data

### `active_outlets`

Stores registered outlet information and heartbeat status. Fields used by the current Admin Form include:

- `outlet_id`
- `outlet_name`
- `outlet_status`
- `outlet_location`
- `active`
- `last_seen`
- `order_api_url`
- `order_api_key`
- `tier`
- `uuid`

`uuid` is the outlet's stable database identifier and is referenced by `outlet_screens.outlet_uid`. `last_seen` records the most recent heartbeat and is used for inactivity checks. The `active` field is separate from the heartbeat timestamp.

### `outlet_screens`

Stores the screen configurations for outlets. The current implementation uses fields including:

- `screen_id`
- `outlet_uid`
- `screen_type`
- `batch_num`
- `tier`
- `orientation`
- `video_uuid`
- `start_datetime`
- `end_datetime`
- `frequency`
- `created_at`
- `updated_at`

Outlet names are retrieved from `active_outlets` through a join rather than maintained as a second source of truth in the screen record.

### `media_library`

Stores the database index of media files in S3. Current fields include:

- `media_id`
- `file_name`
- `object_key`
- `created_at`

### `system_config`

Stores system-wide configuration values. Duration and interval values are stored as milliseconds.

---

## API Overview

The following routes reflect the current controller implementations discussed for the Admin Form. The deployed API base URL is configured in the frontend API client.

### Authentication and admin operations

| Method | Endpoint | Purpose |
|---|---|---|
| `POST` | `/admin/login` | Authenticate an admin and return a token. |
| `GET` | `/admin/check-auth` | Check the current admin authentication state. |
| `POST` | `/admin/logout` | Logout endpoint. |
| `POST` | `/admin/register_outlet` | Register an outlet. |
| `GET` | `/admin/outlets` | Retrieve outlet records. |
| `POST` | `/admin/outlets/refresh-status` | Check inactive outlets and return the latest outlet records. |

### Outlet screen configuration

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/outlet-screens` | Retrieve all outlet screen records. |
| `GET` | `/outlet-screens/{screen_id}` | Retrieve one screen record. |
| `POST` | `/outlet-screens` | Create a screen configuration. |
| `PUT` | `/outlet-screens/{screen_id}` | Update a screen configuration. |
| `DELETE` | `/outlet-screens/{screen_id}` | Delete a screen configuration. |

### Media Library

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/admin/media-library` | Synchronize the media index from S3 and return the media records. |

### System Configuration

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/config` | Retrieve the system configuration. |
| `PUT` | `/config/{field_name}` | Update an existing field value. Request body: `{"value": 123}`. |
| `POST` | `/config/field` | Add a column. Request body: `{"field_name": "new_field", "default_value": 0}`. |
| `DELETE` | `/config/{field_name}` | Delete a non-protected column. |

Successful read endpoints generally return a JSON response with `success` and `data` fields. Mutation endpoints return a `success` flag and a message or error.

---

## Frontend Setup

The frontend is a React and TypeScript application.

### Prerequisites

- Node.js and npm.
- Access to the backend API endpoint.
- Access to the repository's frontend source directory.

### Install dependencies

From the frontend project directory:

```bash
npm install
```

### Configure the API endpoint

Update the API URL configuration in the frontend API client (currently `src/api/client.ts`, depending on the repository layout).

Keep development, staging, and production API URLs separate. Do not point local development at production unless that is explicitly intended.

### Run locally

```bash
npm run dev
```

The current local development origin used during CORS configuration was:

```text
http://localhost:5173
```

### Create a production build

```bash
npm run build
```

Deploy the generated static build using the configured frontend hosting process. The current deployed frontend uses CloudFront.

---

## Backend Setup

The backend is a Flask application deployed through AWS Lambda and API Gateway.

### Prerequisites

- Python 3.x compatible with the deployed Lambda runtime.
- PostgreSQL database access.
- AWS account and permissions for the resources used by the backend.
- AWS CLI / deployment tooling used by the project.

### Install dependencies

From the backend project directory, create and activate a virtual environment, then install the packages listed in the project's dependency file:

```bash
python -m venv .venv
```

Activate the environment:

```bash
# Windows PowerShell
.venv\Scripts\Activate.ps1

# macOS / Linux
source .venv/bin/activate
```

Install dependencies:

```bash
pip install -r requirements.txt
```

The backend uses Flask, psycopg2, and boto3. Other dependencies should be taken from the repository's `requirements.txt` rather than installed ad hoc.

### Local backend execution

The exact Flask entrypoint and Lambda adapter depend on the repository's application entrypoint. Use the module configured by the project for local Flask execution. Do not assume the Lambda handler itself is the Flask CLI module.

### Deploy backend

Deploy the backend using the project's configured Lambda and API Gateway deployment process. Confirm that the API Gateway stages, Lambda integration, environment variables, IAM permissions, and CORS configuration match the target environment.

---

## Environment Configuration

The exact environment variable names should match the backend model and deployment configuration in the repository. The current code shared for this project references the following names:

| Variable | Purpose |
|---|---|
| `OUTLET_DATABASE` | PostgreSQL database name used by the current system configuration model. |
| `DB_USERNAME` | PostgreSQL username where environment-based credentials are used. |
| `DB_PASSWORD` | PostgreSQL password where environment-based credentials are used. |
| `DB_HOSTNAME` | PostgreSQL host. |
| `DB_PORT` | PostgreSQL port. |
| `DB_SECRET_ARN` | Secrets Manager secret identifier for model modules configured to retrieve database credentials from Secrets Manager. |
| `VIDEO_BUCKET_NAME` | S3 bucket containing media files. |
| `S3_MEDIA_PREFIX` | S3 prefix used for the media library; current default is `Global/`. |
| `AWS_REGION` | AWS region for AWS resources, if not supplied by the runtime environment. |

**Credential consistency:** the current codebase has used both environment-based database credentials and Secrets Manager credentials in different model modules. Standardize this before production so the backend has one clear credential source. Never commit database passwords, secret values, AWS access keys, or production tokens to source control.

### CORS

CORS must allow the frontend origin to call API Gateway. The development origin used during implementation was `http://localhost:5173`; the deployed CloudFront origin must also be allowed.

Keep the API Gateway and Lambda CORS settings consistent. Avoid configuring conflicting wildcard and explicit-origin policies. Only allow the origins and HTTP methods required by the application.

---

## Deployment Notes

Before promoting a release:

1. Confirm the frontend API client points to the intended API Gateway stage.
2. Confirm the Lambda environment variables reference the intended database and S3 bucket.
3. Confirm Lambda IAM permissions are limited to the operations required by the backend. The read-only Media Library flow needs S3 listing access; it does not require media upload or deletion permissions.
4. Confirm the Lambda can reach PostgreSQL and retrieve its configured credentials.
5. Confirm API Gateway CORS allows the frontend deployment origin.
6. Test login, outlet loading, status refresh, screen configuration CRUD, media refresh, and system configuration updates in staging.
7. Check CloudWatch logs after testing each backend endpoint.

---

## Operational Notes and Limitations

- **Outlet status refresh:** the dashboard's timer triggers the status-check endpoint while the dashboard is open. It is not a durable scheduled process. A scheduled AWS service such as EventBridge would be a more reliable future option if outlet status must be updated when no administrator has the dashboard open.
- **Status timing:** with a five-minute inactivity threshold and a five-minute dashboard refresh interval, the visible Offline status can lag behind the last heartbeat by several minutes.
- **Media management:** media uploads and deletions are intentionally outside the Admin Form. S3 remains the source of truth; the dashboard refreshes the database index.
- **System configuration precision:** the UI displays `HH:MM:SS`, so it does not represent fractional seconds. Sub-second values are truncated for display and are not preserved when edited and saved through this UI.
- **System configuration schema changes:** adding or dropping columns changes the PostgreSQL table schema. These operations should be restricted to trusted administrators and tested in a non-production environment first.
- **Daily schedules:** the current implementation uses a sentinel date with Malaysia's `+08:00` offset to represent recurring time-of-day schedules. Keep this conversion consistent between the frontend and backend.

---

## Security Checklist

Before production use, verify all of the following:

- [ ] Protect every admin-only API route with backend-side authentication/authorization. Protecting only the frontend route is not sufficient.
- [ ] Ensure frontend requests to protected endpoints include the admin bearer token.
- [ ] Confirm that system configuration and outlet screen mutation endpoints cannot be called by unauthenticated users.
- [ ] Restrict who can add or drop database columns.
- [ ] Store database credentials in the approved secret store and rotate them according to operational policy.
- [ ] Do not expose database credentials or AWS credentials to the browser.
- [ ] Keep S3 media permissions read-only for the Admin Form Lambda unless a separately approved workflow requires write access.
- [ ] Avoid exposing sensitive outlet integration credentials to users who do not need them.
- [ ] Use HTTPS for all deployed frontend-to-backend communication.

---

## Maintenance

When adding a new Admin Form feature, update this README with:

- The feature's purpose and user workflow.
- Any new database tables or columns.
- The new API routes and request/response formats.
- Required environment variables and IAM permissions.
- Deployment and verification steps.

Keep this document aligned with the implementation. If a route, field, environment variable, or deployment process changes, update the relevant section rather than allowing the README to become a second, outdated source of truth.
