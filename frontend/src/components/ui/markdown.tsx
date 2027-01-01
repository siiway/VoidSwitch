import { makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import type { ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

const useStyles = makeStyles({
  root: {
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase400,
    color: tokens.colorNeutralForeground1,
    overflowWrap: "anywhere",
    minWidth: 0,
    "& p": { margin: "0 0 10px" },
    "& > *:last-child": { marginBottom: 0 },
    "& h1, & h2, & h3, & h4": {
      margin: "14px 0 6px",
      lineHeight: tokens.lineHeightBase500,
      fontWeight: tokens.fontWeightSemibold,
    },
    "& h1": { fontSize: tokens.fontSizeBase600 },
    "& h2": { fontSize: tokens.fontSizeBase500 },
    "& h3, & h4": { fontSize: tokens.fontSizeBase400 },
    "& ul, & ol": { margin: "0 0 10px", paddingLeft: "22px" },
    "& li": { margin: "2px 0" },
    "& a": { color: tokens.colorBrandForegroundLink, textDecoration: "none" },
    "& a:hover": { textDecoration: "underline" },
    "& blockquote": {
      margin: "0 0 10px",
      paddingLeft: "10px",
      color: tokens.colorNeutralForeground2,
      borderLeft: `3px solid ${tokens.colorNeutralStroke2}`,
    },
    "& hr": { border: "none", borderTop: `1px solid ${tokens.colorNeutralStroke2}`, margin: "12px 0" },
    "& table": { borderCollapse: "collapse", margin: "0 0 10px", display: "block", overflowX: "auto" },
    "& th, & td": {
      border: `1px solid ${tokens.colorNeutralStroke2}`,
      padding: "4px 8px",
      textAlign: "left",
    },
    "& th": { backgroundColor: tokens.colorNeutralBackground2 },
    "& :not(pre) > code": {
      fontFamily: tokens.fontFamilyMonospace,
      fontSize: "0.9em",
      padding: "1px 5px",
      borderRadius: tokens.borderRadiusSmall,
      backgroundColor: tokens.colorNeutralBackground3,
    },
    "& pre": {
      margin: "0 0 10px",
      padding: "10px 12px",
      borderRadius: tokens.borderRadiusMedium,
      backgroundColor: tokens.colorNeutralBackground3,
      overflowX: "auto",
      fontFamily: tokens.fontFamilyMonospace,
      fontSize: tokens.fontSizeBase200,
    },
    "& img": { maxWidth: "100%", height: "auto", borderRadius: tokens.borderRadiusMedium },
  },
  // Field hints keep the small type Fluent renders them with.
  small: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase300,
    color: tokens.colorNeutralForeground3,
  },
});

function mdComponents(allowImages: boolean) {
  return {
    a: (props: { href?: string; children?: ReactNode }) => (
      <a href={props.href} target="_blank" rel="noopener noreferrer">
        {props.children}
      </a>
    ),
    img: (props: { src?: string; alt?: string; title?: string }) => {
      if (!allowImages || !props.src || !/^https?:\/\//i.test(props.src)) {
        return props.alt ? <span>{props.alt}</span> : null;
      }
      return <img src={props.src} alt={props.alt ?? ""} title={props.title} loading="lazy" />;
    },
  };
}

/**
 * Rendered Markdown. Raw HTML is never interpreted (`skipHtml`): a `<script>` in
 * the source stays inert text. Images can be turned off per caller (e.g.
 * announcements written by non-owners must not embed remote images); even when
 * allowed only http(s) sources render.
 */
export function MarkdownContent({
  children,
  className,
  allowImages = false,
  small = false,
}: {
  children: string;
  className?: string;
  allowImages?: boolean;
  // Field-hint sizing: small, muted type (as Fluent renders hints).
  small?: boolean;
}) {
  const styles = useStyles();
  return (
    <div className={mergeClasses(styles.root, small && styles.small, className)}>
      <Markdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={mdComponents(allowImages)}
      >
        {children}
      </Markdown>
    </div>
  );
}
