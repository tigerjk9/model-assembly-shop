// 수업 안내(lesson.html): 글로 된 화면이다. 여기서 하는 일은 인쇄 단추 하나뿐이다.
// 단추는 이 코드가 돌 때에만 보인다(자바스크립트가 꺼진 브라우저에 눌러도 아무 일 없는 단추를 두지 않는다).

const button = document.getElementById('lesson-print');
button.hidden = false;
button.addEventListener('click', () => window.print());
