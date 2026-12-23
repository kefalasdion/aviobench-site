// "Report as spam": shows Cloudflare's check that a person, not a program, is
// sending the report. The check is fetched only when the report box is opened,
// so a visitor who never reports a post never loads it.
(() => {
	const box = document.querySelector("details.report");
	const holder = box?.querySelector("[data-person-check]");
	const button = box?.querySelector('button[type="submit"]');
	const status = box?.querySelector("[data-person-status]");
	if (!box || !holder || !button) return;

	const say = (text) => {
		if (status) status.textContent = text;
	};
	let started = false;

	function start() {
		if (started || !box.open) return;
		started = true;
		// The report can be sent once the check has passed.
		button.disabled = true;
		say("Checking that you are a person…");
		const script = document.createElement("script");
		script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
		script.async = true;
		script.addEventListener("load", () => {
			window.turnstile.render(holder, {
				sitekey: holder.dataset.sitekey,
				action: "report",
				theme: "light",
				callback: () => {
					button.disabled = false;
					say("");
				},
				"before-interactive-callback": () => {
					say("Tick the box above, then send your report.");
				},
				"expired-callback": () => {
					button.disabled = true;
					say("The check ran out. It is starting again…");
				},
				"error-callback": () => {
					button.disabled = true;
					say("The check did not work. Reload the page and try again.");
					return true;
				},
			});
		});
		script.addEventListener("error", () => {
			say("The check could not be loaded. If you use a blocker, allow challenges.cloudflare.com and reload.");
		});
		document.head.append(script);
	}

	box.addEventListener("toggle", start);
	start();
})();
