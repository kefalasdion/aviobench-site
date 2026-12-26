// On the posting form, the boxes for extra numbers beside each AI model are called
// "Extra number 1" and so on. This repeats the name the author typed for each one,
// so it is clear what goes where. Without this script the form works the same.
(() => {
	for (const box of document.querySelectorAll("[data-extra-name]")) {
		const labels = document.querySelectorAll(`[data-extra-label="${box.dataset.extraName}"]`);
		const plain = `Extra number ${box.dataset.extraName}`;
		const repeat = () => {
			for (const label of labels) label.textContent = box.value.trim() || plain;
		};
		box.addEventListener("input", repeat);
		// Coming back to the page, the browser may have filled the box in again by itself.
		window.addEventListener("pageshow", repeat);
	}
})();
