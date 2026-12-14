const {
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} = require("node:fs");
const { dirname } = require("node:path");

const STATUS_PAGE_URL = "https://status.serus.ai";
const STATE_PATH = ".slack-status/state.json";
const ALERT_INTERVAL_MINUTES = 60;

function readSites() {
	const summary = JSON.parse(readFileSync("history/summary.json", "utf8"));
	return summary.map((site) => {
		const history = readFileSync(`history/${site.slug}.yml`, "utf8");
		const status = history.match(/^status:\s*(\S+)/m);
		const code = history.match(/^code:\s*(\d+)/m);
		return {
			name: site.name,
			slug: site.slug,
			status: status ? status[1] : site.status,
			code: code ? code[1] : "",
			uptimeDay: site.uptimeDay,
			uptimeWeek: site.uptimeWeek,
			timeDay: site.timeDay,
			timeWeek: site.timeWeek,
			dailyMinutesDown: site.dailyMinutesDown,
		};
	});
}

function readState() {
	if (!existsSync(STATE_PATH)) {
		return {
			lastSentAt: null,
			alertedSlugs: [],
			downSince: {},
			recoveredAt: null,
		};
	}
	return JSON.parse(readFileSync(STATE_PATH, "utf8"));
}

function writeState(state) {
	mkdirSync(dirname(STATE_PATH), { recursive: true });
	writeFileSync(STATE_PATH, JSON.stringify(state));
}

function minutesBetween(from, to) {
	return Math.round(
		(new Date(to).getTime() - new Date(from).getTime()) / 60000,
	);
}

function formatDuration(minutes) {
	if (minutes < 60) {
		return `${minutes} min`;
	}
	const hours = Math.floor(minutes / 60);
	const rest = minutes % 60;
	if (rest === 0) {
		return `${hours} h`;
	}
	return `${hours} h ${rest} min`;
}

function formatTime(iso) {
	return new Date(iso).toLocaleString("en-GB", {
		timeZone: "Europe/Berlin",
		day: "numeric",
		month: "short",
		hour: "2-digit",
		minute: "2-digit",
	});
}

function average(values) {
	return values.reduce((total, value) => total + value, 0) / values.length;
}

function percent(value) {
	return Number.parseFloat(value);
}

function statusPageContext() {
	return {
		type: "context",
		elements: [
			{ type: "mrkdwn", text: `<${STATUS_PAGE_URL}|status.serus.ai>` },
		],
	};
}

async function postToSlack(text, blocks) {
	const response = await fetch(process.env.SLACK_WEBHOOK_URL, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ text, blocks }),
	});
	if (!response.ok) {
		throw new Error(`Slack webhook returned ${response.status}`);
	}
}

function downtimeMessage(downSites, downSince) {
	const lines = downSites.map((site) => {
		const label = site.status === "degraded" ? "is slow" : "is down";
		const code = site.code && site.code !== "0" ? ` (HTTP ${site.code})` : "";
		return `• *${site.name}* ${label} since ${formatTime(downSince[site.slug])}${code}`;
	});
	const title =
		downSites.length === 1
			? `${downSites[0].name} is down`
			: `${downSites.length} Serus services are down`;
	return {
		text: title,
		blocks: [
			{
				type: "header",
				text: { type: "plain_text", text: `🔴 ${title}`, emoji: true },
			},
			{ type: "section", text: { type: "mrkdwn", text: lines.join("\n") } },
			{
				type: "context",
				elements: [
					{
						type: "mrkdwn",
						text: `Next update in about an hour if it is still down · <${STATUS_PAGE_URL}|status.serus.ai>`,
					},
				],
			},
		],
	};
}

function recoveryMessage(incidentStartedAt, recoveredAt) {
	const duration = formatDuration(
		minutesBetween(incidentStartedAt, recoveredAt),
	);
	const title = "All Serus services are back up";
	return {
		text: title,
		blocks: [
			{
				type: "header",
				text: { type: "plain_text", text: `🟢 ${title}`, emoji: true },
			},
			{
				type: "section",
				text: {
					type: "mrkdwn",
					text: `Back up since ${formatTime(recoveredAt)} after ${duration} of downtime.`,
				},
			},
			statusPageContext(),
		],
	};
}

async function sendDowntimeAlert({ core }) {
	const now = new Date().toISOString();
	const sites = readSites();
	const state = readState();
	const stateBefore = JSON.stringify(state);

	const downSites = sites.filter((site) => site.status !== "up");
	const downSince = {};
	for (const site of downSites) {
		downSince[site.slug] = state.downSince[site.slug] ?? now;
	}
	state.downSince = downSince;

	if (downSites.length > 0) {
		state.recoveredAt = null;
	}
	if (
		downSites.length === 0 &&
		state.alertedSlugs.length > 0 &&
		!state.recoveredAt
	) {
		state.recoveredAt = now;
	}

	const canSend =
		!state.lastSentAt ||
		minutesBetween(state.lastSentAt, now) >= ALERT_INTERVAL_MINUTES;

	if (canSend && downSites.length > 0) {
		const message = downtimeMessage(downSites, downSince);
		await postToSlack(message.text, message.blocks);
		if (state.alertedSlugs.length === 0) {
			state.incidentStartedAt = Object.values(downSince).sort()[0];
		}
		state.alertedSlugs = downSites.map((site) => site.slug);
		state.lastSentAt = now;
		core.info(`Sent downtime alert for ${state.alertedSlugs.join(", ")}`);
	}

	if (canSend && downSites.length === 0 && state.alertedSlugs.length > 0) {
		const message = recoveryMessage(state.incidentStartedAt, state.recoveredAt);
		await postToSlack(message.text, message.blocks);
		state.alertedSlugs = [];
		state.incidentStartedAt = null;
		state.recoveredAt = null;
		state.lastSentAt = now;
		core.info("Sent recovery message");
	}

	if (!canSend && downSites.length > 0) {
		core.info(
			`Down: ${downSites.map((site) => site.slug).join(", ")}; last alert ${state.lastSentAt}`,
		);
	}

	writeState(state);
	core.setOutput(
		"state-changed",
		String(JSON.stringify(state) !== stateBefore),
	);
}

async function sendDailyStats({ core }) {
	const sites = readSites();
	const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);

	const fields = sites.map((site) => {
		const minutesDown = site.dailyMinutesDown[yesterday] ?? 0;
		const downtime =
			minutesDown > 0 ? `\nDown ${formatDuration(minutesDown)} yesterday` : "";
		return {
			type: "mrkdwn",
			text: `*${site.name}*\n${site.uptimeDay} up · ${site.timeDay} ms${downtime}`,
		};
	});

	const uptimeDay = average(
		sites.map((site) => percent(site.uptimeDay)),
	).toFixed(2);
	const timeDay = Math.round(average(sites.map((site) => site.timeDay)));
	const uptimeWeek = average(
		sites.map((site) => percent(site.uptimeWeek)),
	).toFixed(2);
	const timeWeek = Math.round(average(sites.map((site) => site.timeWeek)));
	const downNow = sites
		.filter((site) => site.status !== "up")
		.map((site) => site.name);
	const current =
		downNow.length === 0
			? "All services are up right now."
			: `Down right now: ${downNow.join(", ")}.`;

	const title = "Serus daily status";
	await postToSlack(title, [
		{
			type: "header",
			text: { type: "plain_text", text: `📊 ${title}`, emoji: true },
		},
		{
			type: "section",
			text: {
				type: "mrkdwn",
				text: `Average across services: *${uptimeDay}%* uptime, *${timeDay} ms* response time.\nLast 7 days: ${uptimeWeek}% uptime, ${timeWeek} ms response time.\n${current}`,
			},
		},
		{ type: "section", fields },
		statusPageContext(),
	]);
	core.info("Sent daily stats");
}

module.exports = { sendDowntimeAlert, sendDailyStats };
