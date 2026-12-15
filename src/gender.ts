import nlp from 'compromise';

export type Gender = 'F' | 'M';

const TITLE_GENDER: Record<string, Gender> = {
  mr: 'M', sir: 'M', lord: 'M',
  mrs: 'F', ms: 'F', miss: 'F', dame: 'F', lady: 'F',
};

const FEMALE = new Set(
  'ivy freya lily florence grace poppy holly jade priya anjali neha pooja divya kavya ananya shreya sunita anita deepa meera nisha aaliyah ayesha zainab khadija ngozi chiamaka funmilayo yetunde adaeze mei ling xiu yan siobhan aoife ciara roisin niamh mairead'
    .split(' '),
);
const MALE = new Set(
  'jack leo alfie mason mark raj vikram rahul rohit arjun aarav vivaan ishaan aditya karan suresh ramesh sanjay imran bilal hamza usman tariq olumide chinedu emeka tunde kwame kofi jian hao wei ciaran cian oisin padraig seamus'
    .split(' '),
);
const UNISEX = new Set(
  'alex sam charlie jamie chris robin casey morgan riley frankie jo jesse kim lee ashley jordan taylor drew ali kai rowan ellis'
    .split(' '),
);

export function titleGender(title: string): Gender | undefined {
  return TITLE_GENDER[title.replace(/\.$/, '').toLowerCase()];
}

export function nameGender(firstName: string): Gender | undefined {
  const lower = firstName.toLowerCase();
  if (UNISEX.has(lower)) return undefined;
  if (FEMALE.has(lower)) return 'F';
  if (MALE.has(lower)) return 'M';
  const doc = nlp(firstName);
  if (doc.has('#FemaleName')) return 'F';
  if (doc.has('#MaleName')) return 'M';
  return undefined;
}
