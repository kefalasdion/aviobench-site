// The "Share" box of a post. Without this script the box still opens, the picture can be
// saved and the links to the social networks work. The script adds what a browser can only
// do with one: the phone's own share menu, and copying the picture or the link.
(() => {
	const pictures = new WeakMap();

	/** The picture as a file. Fetched once, when the box opens, so that it is there when a button is pressed. */
	function picture(box) {
		if (!pictures.has(box)) {
			const file = fetch(box.dataset.picture).then(async (response) => {
				if (!response.ok) throw new Error(`The server answered ${response.status}`);
				return new File([await response.blob()], box.dataset.file, { type: "image/png" });
			});
			// A picture that did not arrive is asked for again the next time.
			file.catch(() => pictures.delete(box));
			pictures.set(box, file);
		}
		return pictures.get(box);
	}

	function canSendFiles() {
		try {
			return !!navigator.canShare?.({ files: [new File([""], "picture.png", { type: "image/png" })] });
		} catch {
			return false;
		}
	}

	const can = {
		send: canSendFiles(),
		"copy-picture": !!navigator.clipboard?.write && "ClipboardItem" in window,
		"copy-link": !!navigator.clipboard?.writeText,
	};

	const act = {
		async send(box) {
			const file = await picture(box);
			await navigator.share({ files: [file], title: box.dataset.title, text: `${box.dataset.title}\n${box.dataset.link}` });
			return "";
		},
		async "copy-picture"(box) {
			// Handed over as a promise: Safari allows copying only at the moment the button is pressed.
			await navigator.clipboard.write([new ClipboardItem({ "image/png": picture(box) })]);
			return "Picture copied. Paste it into your post.";
		},
		async "copy-link"(box) {
			await navigator.clipboard.writeText(box.dataset.link);
			return "Link copied.";
		},
	};

	// "toggle" does not travel up the page, so it is caught on the way down. That way
	// posts loaded later, while scrolling, work as well.
	document.addEventListener(
		"toggle",
		(event) => {
			const details = event.target;
			if (!(details instanceof HTMLDetailsElement) || !details.open) return;
			const box = details.querySelector("[data-share]");
			if (!box) return;
			for (const button of box.querySelectorAll("button[data-do]")) button.hidden = !can[button.dataset.do];
			if (can.send || can["copy-picture"]) picture(box).catch(() => {});
		},
		true,
	);

	document.addEventListener("click", async (event) => {
		const button = event.target instanceof Element ? event.target.closest("[data-share] button[data-do]") : null;
		if (!button) return;
		const box = button.closest("[data-share]");
		const status = box.querySelector("[data-share-status]");
		status.textContent = "";
		try {
			status.textContent = await act[button.dataset.do](box);
		} catch (error) {
			// Closing the phone's share menu without choosing anything is not a fault.
			if (error?.name !== "AbortError") status.textContent = "That did not work. Save the picture instead.";
		}
	});
})();
