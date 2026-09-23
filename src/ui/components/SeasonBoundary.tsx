import { Component, type ReactNode } from "react";
import { Text } from "ink";
import { cleanText } from "../../util/format";

export class SeasonBoundary extends Component<{ children: ReactNode }, { error: string | null }> {
  state: { error: string | null } = { error: null };
  static getDerivedStateFromError(error: Error) { return { error: error.message }; }
  render() {
    if (this.state.error !== null) return <Text color="red">Season view failed: {cleanText(this.state.error)}. Restart Torlnk.</Text>;
    return this.props.children;
  }
}
