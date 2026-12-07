// The founder note on the homepage. EMPTY ON PURPOSE: nothing renders until the
// owner fills this in with real details. Never put placeholder or invented
// content here.
//
//   name     how you want to be named, e.g. "First Last"
//   role     e.g. "Founder, PrepFlow"
//   photo    a path under /public (e.g. "/site/founder.jpg"), square, 400px or larger
//   story    two or three short paragraphs: why you built PrepFlow, in your own words
//   linkedin full profile URL (optional)
export const FOUNDER: { name: string; role: string; photo: string; story: string[]; linkedin: string } = {
  name: "",
  role: "",
  photo: "",
  story: [],
  linkedin: "",
};

export const FOUNDER_READY = Boolean(FOUNDER.name && FOUNDER.story.length > 0);
