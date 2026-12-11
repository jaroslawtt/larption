import { type Editor } from "@tiptap/react";
import { type FC, useId } from "react";
import { DOCUMENT_TEMPLATES } from "../../constants/constants";
import { type DocumentTemplate } from "../../types/types";
import { Icon } from "~/libs/components/components";
import { Button } from "~/libs/components/ui/ui";

type Properties = {
  // null before the editor mounts: the templates are drawn but unavailable.
  editor: Editor | null;
};

// foreground-600 is 7.5:1 on white, well above the 3:1 a focus indicator
// needs.
const CARD_CLASS =
  "block h-[88px] rounded-lg border bg-background p-3 text-left outline-none hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground-600 aria-disabled:cursor-default aria-disabled:hover:bg-background";

// The template replaces the blank document whole, title included: templates
// show only while the document is blank, so there is nothing to keep. The
// content goes in as JSON through the editor's own schema. The caret lands
// at its end: the button that had focus is about to go away, and focus
// would otherwise fall back to the page.
const applyTemplate = (editor: Editor, template: DocumentTemplate): void => {
  editor.chain().setContent(template.content).focus("end").run();
};

type TemplateCardProperties = {
  editor: Editor | null;
  template: DocumentTemplate;
};

// One template: named by its title alone, with the sections it brings
// ("Agenda · notes") as the description, so a screen reader says the name
// first and the detail after.
const TemplateCard: FC<TemplateCardProperties> = ({ editor, template }) => {
  const nameId = useId();
  const descriptionId = useId();

  return (
    <button
      type="button"
      aria-labelledby={nameId}
      aria-describedby={descriptionId}
      aria-disabled={editor === null ? "true" : undefined}
      className={CARD_CLASS}
      onClick={() => {
        if (editor !== null) {
          applyTemplate(editor, template);
        }
      }}
    >
      <Icon
        name={template.icon}
        strokeWidth={1.8}
        className="size-4 text-foreground-600"
      />
      <span id={nameId} className="block pt-2.5 text-[13px] font-medium">
        {template.name}
      </span>
      <span
        id={descriptionId}
        className="block text-[11.5px] text-muted-foreground"
      >
        {template.description}
      </span>
    </button>
  );
};

// What a blank new document offers under its text: three templates to start
// from, and the note that nobody else is here yet with an Invite button,
// which does nothing yet. DocumentWorkspace shows it whenever the text is
// blank: the first character or a template hides it, and it comes back if
// everything is deleted again.
const EmptyDocumentState: FC<Properties> = ({ editor }) => {
  const labelId = useId();

  return (
    <div className="mt-6 md:mt-[34px]">
      <p
        id={labelId}
        className="pb-2.5 text-[11px] font-medium tracking-[0.06em] text-muted-foreground uppercase"
      >
        Or start from a template
      </p>
      <div
        role="group"
        aria-labelledby={labelId}
        className="grid grid-cols-1 gap-2.5 md:grid-cols-3 pb-7"
      >
        {DOCUMENT_TEMPLATES.map((template) => (
          <TemplateCard key={template.id} editor={editor} template={template} />
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-[11px] rounded-lg border bg-sidebar px-3.5 py-3">
        <Icon
          name="users"
          strokeWidth={1.8}
          className="size-4 shrink-0 text-foreground-600"
        />
        <p className="min-w-0 flex-[1_1_14rem] text-[12.5px] leading-normal text-foreground-600">
          You are the only one here. Invite someone and you will see their
          cursor as they type.
        </p>
        <Button
          type="button"
          aria-disabled="true"
          className="ml-auto h-[30px] max-md:h-10 shrink-0 rounded-md px-3 text-[12.5px]"
        >
          Invite
        </Button>
      </div>
    </div>
  );
};

export { EmptyDocumentState };
