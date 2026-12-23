// Loads older posts into the feed as the reader scrolls near its end, the way
// social feeds do. Without this script the "Show older posts" link still works
// as an ordinary link to the next page.
(() => {
	const feed = document.querySelector("[data-feed]");
	if (!feed || !("IntersectionObserver" in window)) return;
	const status = feed.querySelector("[data-feed-status]");
	let busy = false;

	// Start loading a little before the link scrolls into view, so the reader rarely waits.
	const watcher = new IntersectionObserver(
		(entries) => {
			if (entries.some((entry) => entry.isIntersecting)) loadMore();
		},
		{ rootMargin: "300px 0px 900px 0px" },
	);

	function watch() {
		const link = feed.querySelector("a[data-more]");
		if (link) watcher.observe(link);
	}

	async function loadMore() {
		const link = feed.querySelector("a[data-more]");
		if (!link || busy) return;
		busy = true;
		watcher.unobserve(link);
		const pager = link.closest(".pager");
		const label = link.textContent;
		pager.classList.add("pager-busy");
		link.textContent = "Loading more posts…";
		try {
			const response = await fetch(link.dataset.more, { headers: { Accept: "text/html" } });
			if (!response.ok) throw new Error(`The server answered ${response.status}`);
			const holder = document.createElement("template");
			holder.innerHTML = await response.text();
			const added = holder.content.querySelectorAll("article").length;
			pager.replaceWith(holder.content);
			if (status) status.textContent = added === 1 ? "1 more post loaded." : `${added} more posts loaded.`;
		} catch {
			// Leave an ordinary link behind: pressing it opens the older posts as a page.
			link.removeAttribute("data-more");
			link.textContent = label;
			pager.classList.remove("pager-busy");
		}
		busy = false;
		// The new link sits a whole batch further down, so nothing more loads until
		// the reader has scrolled most of the way through what just arrived.
		watch();
	}

	// Pressing the link loads the posts in place as well.
	feed.addEventListener("click", (event) => {
		const link = event.target instanceof Element ? event.target.closest("a[data-more]") : null;
		if (!link) return;
		event.preventDefault();
		loadMore();
	});

	watch();
})();
