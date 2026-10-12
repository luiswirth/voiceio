// Cuts streamed text into sentences, the unit that speech is synthesized in,
// so that speaking starts before the reply is complete. The first piece may
// end at a clause of `clause` words or more, so that speaking starts before
// the first sentence is complete too.
export class Sentences {
	private buffer = "";
	private first = true;
	private readonly clause: number;

	constructor(clause = 4) {
		this.clause = clause;
	}

	// Appends a chunk and returns the sentences it completes.
	add(chunk: string): string[] {
		this.buffer += chunk;
		const sentences: string[] = [];
		for (let end = this.boundary(); end !== null; end = this.boundary()) {
			sentences.push(...clean(this.buffer.slice(0, end)));
			this.buffer = this.buffer.slice(end);
			this.first = false;
		}
		return sentences;
	}

	// Returns what is left once the stream has ended.
	flush(): string[] {
		const rest = clean(this.buffer);
		this.buffer = "";
		return rest;
	}

	// The end of the first sentence: after a terminator followed by
	// whitespace, or at a line break; for the first piece, also after a
	// comma or a dash that ends a clause long enough.
	private boundary(): number | null {
		let previous: string | null = null;
		let words = 0;
		for (let index = 0; index < this.buffer.length; index++) {
			const character = this.buffer.charAt(index);
			if (newline.test(character)) return index + 1;
			if (whitespace.test(character) && previous !== null) {
				if (".!?;:".includes(previous)) return index;
				if (this.first && words + 1 >= this.clause && ",–—".includes(previous))
					return index;
				if (!whitespace.test(previous)) words += 1;
			}
			previous = character;
		}
		return null;
	}
}

const newline = /[\n\r\v\f\u0085\u2028\u2029]/;
const whitespace = /\s/;

// Drops markup that would be read aloud literally: emphasis, headings,
// code, and the markup of addressing, `@name` and `@cc:name`, of which the
// name is read. An address in an email is no markup.
function clean(text: string): string[] {
	const spoken = text
		.replace(/[*#`]/g, "")
		.replace(/(?<![\w.])\\?@(?:cc:)?(?=\w)/g, "")
		.trim();
	return spoken === "" ? [] : [spoken];
}
