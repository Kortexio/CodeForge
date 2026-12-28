const nav = document.getElementById('nav');
const button = document.querySelector('.menu-btn');
if (nav && button) {
	button.addEventListener('click', () => {
		const open = nav.classList.toggle('open');
		button.setAttribute('aria-expanded', open ? 'true' : 'false');
	});
}
