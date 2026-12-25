// 붙여 넣은 글에서 티처블 머신 모델 주소를 찾아 기준 주소로 바꿉니다.
function tmBase(text) {
  const m = String(text).trim().match(/(?:teachablemachine\.withgoogle\.com\/models|storage\.googleapis\.com\/tm-model)\/([A-Za-z0-9_-]{6,20})(?:[\/?#]|$)/);
  return m ? { id: m[1], base: `https://teachablemachine.withgoogle.com/models/${m[1]}/` } : null;
}
if (typeof module !== 'undefined') module.exports = { tmBase };
